import { ClientSession } from 'mongoose';
import { CURRENCY } from '../config/stripe';
import Course from '../models/Course';
import Instructor from '../models/Instructor';
import Orders, { ORDER, SOLD } from '../models/Orders';
import SimulatedPayout, { ISimulatedPayout } from '../models/SimulatedPayout';
import { AppError } from '../utils/AppError';
import { sumPaise, toPaise, toRupees } from '../utils/money';
import { inTransaction } from '../utils/transaction';
import { INSTRUCTOR_SHARE_PERCENT, adjustBalance, disputedPaise, orderPaise, orderShare, permanentlyRecoveredPaise, refundedPaise, shareLost, splitRepeats } from './ledger';

const PAGE_SIZE = 10;

type Entry = {
  type: 'sale' | 'refund' | 'simulated_payout' | 'dispute';
  date: Date;
  courseId?: unknown;
  /** What the student paid or got back. */
  orderPaise?: number;
  /** The effect on the instructor's balance. */
  amountPaise: number;
};

/** Reads the records that earnings are made of. Nothing here depends on current course fees. */
const loadRecords = async (instructorId: string, tx: ClientSession | null) => {
  const orders = await Orders.find({ tutorId: instructorId, ...SOLD }).sort({ createdAt: 1, _id: 1 }).session(tx).lean() as unknown as ORDER[];
  const payouts = await SimulatedPayout.find({ instructorId }).session(tx).lean() as unknown as ISimulatedPayout[];
  const instructor = await Instructor.findById(instructorId).select('currentBalance transactions').session(tx).lean();
  if (!instructor) throw new AppError(404, 'Instructor not found');

  // The old "withdrawals" never sent money to anyone either. They did lower the balance.
  const legacy = instructor.transactions ?? [];
  const legacyPayouts = legacy.filter(({ amount }) => amount > 0);
  return {
    ...splitRepeats(orders),
    payouts: [
      ...payouts.map(({ createdAt, amountPaise }) => ({ date: createdAt, amountPaise })),
      ...legacyPayouts.map(({ date, amount }) => ({ date, amountPaise: Math.round(amount * 100) })),
    ],
    storedBalancePaise: Math.round((instructor.currentBalance ?? 0) * 100),
    invalidLegacyPayouts: legacy.length - legacyPayouts.length,
  };
};

type Records = Awaited<ReturnType<typeof loadRecords>>;

const summarise = ({ sales, payouts }: Records) => {
  const grossEarningsPaise = sumPaise(sales.map(orderShare));

  // Three cumulative layers of lost share per order: refunds, then disputes lost, then disputes
  // still open. Each is the increment over the layer below, so they never overlap or exceed the
  // order's share — the key safeguard against double-counting a reversal.
  const refundedBase = (order: ORDER) => Math.min(orderPaise(order), refundedPaise(order));
  const lostBase = (order: ORDER) => permanentlyRecoveredPaise(order); // refunds + disputes lost
  const openBase = (order: ORDER) =>
    Math.min(orderPaise(order), refundedPaise(order) + disputedPaise(order, ['lost']) + disputedPaise(order, ['open']));

  const refundsPaise = sumPaise(sales.map((order) => shareLost(order, refundedBase(order))));
  const disputesLostPaise = sumPaise(sales.map((order) => shareLost(order, lostBase(order)) - shareLost(order, refundedBase(order))));
  const disputedReservedPaise = sumPaise(sales.map((order) => shareLost(order, openBase(order)) - shareLost(order, lostBase(order))));

  const simulatedPayoutsPaise = sumPaise(payouts.map((payout) => payout.amountPaise));
  const netEarningsPaise = grossEarningsPaise - refundsPaise - disputesLostPaise;
  // What the stored balance should equal: earnings, less refunds, lost disputes and payouts. Open
  // disputes do not change the stored balance; they only hold money back from withdrawal.
  const settledBalancePaise = netEarningsPaise - simulatedPayoutsPaise;
  return {
    currency: CURRENCY,
    sharePercent: INSTRUCTOR_SHARE_PERCENT,
    /** What students paid. */
    grossSalesPaise: sumPaise(sales.map(orderPaise)),
    /** The instructor's share of it. */
    grossEarningsPaise,
    /** The part of that share returned to students. */
    refundsPaise,
    /** The share lost to chargebacks decided against the instructor. */
    disputesLostPaise,
    netEarningsPaise,
    simulatedPayoutsPaise,
    /** Share reserved while a chargeback is open: not lost yet, but not withdrawable either. */
    disputedReservedPaise,
    settledBalancePaise,
    /** What may actually be withdrawn. Negative when a refund or dispute follows a payout. */
    availableBalancePaise: settledBalancePaise - disputedReservedPaise,
    /** TutorG cannot transfer money to a bank account. */
    actualPayoutsSupported: false,
  };
};

export const getEarnings = async (instructorId: string) => summarise(await loadRecords(instructorId, null));

const toEntries = ({ sales, payouts }: Records): Entry[] => [
  ...sales.flatMap((order): Entry[] => {
    const { courseId } = order;
    const paid = orderPaise(order);
    let refunded = 0;
    const refunds = (order.refunds ?? []).map(({ amountPaise, date }): Entry => {
      const before = shareLost(order, refunded);
      refunded += amountPaise;
      return { type: 'refund', date, courseId, orderPaise: -amountPaise, amountPaise: before - shareLost(order, refunded) };
    });
    // Lost chargebacks reduce the balance; they layer on top of refunds and cap at the order. Open
    // and won disputes do not change the stored balance (they are reported as a reserved amount).
    let recovered = refundedPaise(order);
    const disputes = (order.disputes ?? []).filter((dispute) => dispute.status === 'lost').map(({ amountPaise, date }): Entry => {
      const before = shareLost(order, Math.min(paid, recovered));
      recovered += amountPaise;
      return { type: 'dispute', date, courseId, orderPaise: -amountPaise, amountPaise: before - shareLost(order, Math.min(paid, recovered)) };
    });
    return [{ type: 'sale', date: order.createdAt, courseId, orderPaise: paid, amountPaise: orderShare(order) }, ...refunds, ...disputes];
  }),
  ...payouts.map(({ date, amountPaise }): Entry => ({ type: 'simulated_payout', date, amountPaise: -amountPaise })),
];

/** Everything that changed the balance, newest first. It does not say who bought a course. */
export const getHistory = async (instructorId: string, page: number) => {
  // Reversed first, so that entries of the same moment also come newest first.
  const all = toEntries(await loadRecords(instructorId, null)).reverse().sort((a, b) => +new Date(b.date) - +new Date(a.date));
  const shown = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const courses = await Course.find({ _id: { $in: shown.map((entry) => entry.courseId).filter(Boolean) } }).select('title').lean();
  const titles = new Map(courses.map((course) => [String(course._id), course.title]));
  return {
    page,
    pages: Math.max(1, Math.ceil(all.length / PAGE_SIZE)),
    total: all.length,
    entries: shown.map(({ courseId, ...entry }) => ({
      ...entry, ...(courseId ? { courseTitle: titles.get(String(courseId)) ?? 'Deleted course' } : {}),
    })),
  };
};

/**
 * Lowers the available balance as a payout would. No money moves and Stripe is not involved.
 *
 * Every sale, refund and payout changes the instructor's stored balance in its transaction. Two
 * of them at once therefore conflict, and the one that is run again sees the other's result: the
 * same money cannot be paid out twice.
 */
export const simulatePayout = (instructorId: string, amount: string, requestId: string) => {
  const amountPaise = toPaise(amount);
  return inTransaction(async (tx) => {
    const earlier = await SimulatedPayout.findOne({ instructorId, requestId }).session(tx);
    if (earlier) {
      if (earlier.amountPaise !== amountPaise) throw new AppError(409, 'This request was already used for another amount');
      return earlier;
    }
    const { availableBalancePaise } = summarise(await loadRecords(instructorId, tx));
    if (amountPaise > availableBalancePaise) {
      throw new AppError(409, `Your available balance is ₹${toRupees(availableBalancePaise).toFixed(2)}`);
    }
    const [payout] = await SimulatedPayout.create([{ instructorId, requestId, amountPaise }], { session: tx });
    await adjustBalance(instructorId, -amountPaise, tx);
    return payout;
  });
};

/**
 * Compares the stored balance with the one that follows from orders, refunds and payouts, and
 * lists what may explain a difference. It only reads: a person decides what to correct.
 */
export const reconcile = async (instructorId: string) => {
  // One moment in time, so that a sale during the check is not reported as a difference.
  const records = await inTransaction((tx) => loadRecords(instructorId, tx));
  const { settledBalancePaise, disputedReservedPaise } = summarise(records);
  return {
    instructorId,
    storedBalancePaise: records.storedBalancePaise,
    // The stored balance tracks settled money. Open disputes hold money back from withdrawal
    // without changing the stored balance, so they are reported separately, not as a difference.
    expectedBalancePaise: settledBalancePaise,
    differencePaise: records.storedBalancePaise - settledBalancePaise,
    disputedReservedPaise,
    /** Credited by an older version although the student had already paid for the course. */
    repeatedOrders: records.repeats.map((order) => ({ orderId: String(order._id), sharePaise: orderShare(order) })),
    ordersWithFractionsOfPaise: records.sales.filter((order) => orderPaise(order) / 100 !== order.amount).map((order) => String(order._id)),
    invalidLegacyPayouts: records.invalidLegacyPayouts,
  };
};
