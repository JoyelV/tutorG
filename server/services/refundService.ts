import { ClientSession } from 'mongoose';
import Stripe from 'stripe';
import { stripe } from '../config/stripe';
import Course from '../models/Course';
import Orders, { DUPLICATE, ORDER, PAID, REFUNDED, UNPAID } from '../models/Orders';
import Refund from '../models/Refund';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { sumPaise } from '../utils/money';
import { inTransaction } from '../utils/transaction';
import { grantCourse } from './fulfilmentService';
import { adjustBalance, orderPaise, permanentlyRecoveredPaise, refundedPaise, shareLost, splitRepeats } from './ledger';

type Allocation = { order: ORDER; amountPaise: number };

const left = (order: ORDER): number => orderPaise(order) - refundedPaise(order);

/**
 * Decides which orders a refund belongs to. Stripe only knows the payment, which can cover
 * courses of several instructors. When that leaves a choice, the answer is null: a guess would
 * take money from the wrong instructor.
 */
const allocate = (refund: Stripe.Refund, orders: ORDER[]): Allocation[] | null => {
  const named = refund.metadata?.orderId;
  const open = orders.filter((order) => left(order) > 0 && (!named || String(order._id) === named));
  if (!named && refund.amount === sumPaise(open.map(left))) return open.map((order) => ({ order, amountPaise: left(order) }));
  // A payment for a course the student already owned is what a refund is expected for.
  const duplicates = open.filter((order) => order.status === DUPLICATE && left(order) === refund.amount);
  const [order, ...others] = open.length > 1 ? duplicates : open;
  return order && others.length === 0 && refund.amount <= left(order) ? [{ order, amountPaise: refund.amount }] : null;
};

/** The student got all the money back, so the course goes too. */
const endPurchase = async (order: ORDER, tx: ClientSession): Promise<void> => {
  const { _id, studentId, courseId, sessionId } = order;
  await Orders.updateOne({ _id }, { status: REFUNDED, holdsCourse: false }, { session: tx });
  // Older versions could save one payment twice. The copy must not keep the course.
  if (sessionId) {
    await Orders.updateMany({ _id: { $ne: _id }, sessionId, studentId, courseId, ...PAID }, { status: REFUNDED }, { session: tx });
  }
  if (await Orders.exists({ studentId, courseId, ...PAID }).session(tx)) return;

  // A second payment for the course that was not refunded now becomes the purchase.
  const spare = await Orders.findOne({ studentId, courseId, status: DUPLICATE, 'refunds.0': { $exists: false } }).session(tx);
  if (spare) await grantCourse(spare, {}, tx);
  else await Course.updateOne({ _id: courseId }, { $pull: { students: studentId } }, { session: tx });
};

const applyTo = async ({ order, amountPaise }: Allocation, refund: Stripe.Refund, tx: ClientSession): Promise<void> => {
  const entry = { refundId: refund.id, amountPaise, date: new Date(refund.created * 1000) };
  await Orders.updateOne({ _id: order._id }, { $push: { refunds: entry } }, { session: tx });
  if (order.status === DUPLICATE) return; // it never earned anything or gave access

  // Layer this refund on top of what disputes have already taken, so a refund and a lost
  // chargeback on the same order can never reverse more than the order's share.
  const before = permanentlyRecoveredPaise(order);
  const after = Math.min(orderPaise(order), before + amountPaise);
  await adjustBalance(order.tutorId, shareLost(order, before) - shareLost(order, after), tx);
  if (amountPaise === left(order)) await endPurchase(order, tx);
};

/** Orders of the old version did not store the payment, only the Checkout session. */
const findSessionId = async (paymentIntentId: string): Promise<string | undefined> => {
  if (await Orders.exists({ paymentIntentId })) return undefined;
  const { data } = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  return data[0]?.id;
};

/** Deducts a refund made in Stripe, once, however often and in whatever order it is reported. */
export const recordRefund = async (refund: Stripe.Refund): Promise<void> => {
  const paymentIntent = refund.payment_intent;
  const paymentIntentId = typeof paymentIntent === 'string' ? paymentIntent : paymentIntent?.id;
  if (!paymentIntentId) {
    logger.error(`Refund ${refund.id} names no payment; nothing was changed`);
    return;
  }

  if (refund.status === 'failed' || refund.status === 'canceled') {
    if (await Refund.exists({ _id: refund.id, status: 'applied' })) {
      logger.error(`Refund ${refund.id} was deducted and then ${refund.status}: review payment ${paymentIntentId}`);
    }
    return;
  }
  if (refund.status !== 'succeeded') return; // Stripe reports it again once it is decided

  const sessionId = await findSessionId(paymentIntentId);
  const applied = await inTransaction(async (tx) => {
    if (await Refund.exists({ _id: refund.id, status: 'applied' }).session(tx)) return true;

    const orders = await Orders.find(sessionId ? { sessionId } : { paymentIntentId }).sort({ createdAt: 1, _id: 1 }).session(tx);
    if (orders.some(({ status }) => UNPAID.includes(status))) {
      throw new AppError(409, `Refund ${refund.id} arrived before its payment was processed`); // Stripe tries again
    }
    const duplicates = orders.filter(({ status }) => status === DUPLICATE);
    const allocations = allocate(refund, [...splitRepeats(orders.filter((order) => !duplicates.includes(order))).sales, ...duplicates]);
    for (const allocation of allocations ?? []) await applyTo(allocation, refund, tx);

    await Refund.updateOne({ _id: refund.id }, {
      paymentIntentId, amountPaise: refund.amount, createdAt: new Date(refund.created * 1000), status: allocations ? 'applied' : 'needs_review',
    }, { upsert: true, session: tx });
    return allocations !== null;
  });
  if (!applied) {
    logger.error(`Refund ${refund.id} of payment ${paymentIntentId} needs review: it matches no single order. Set its metadata orderId in Stripe to assign it`);
  }
};
