import { ClientSession } from 'mongoose';
import Stripe from 'stripe';
import { stripe } from '../config/stripe';
import Course from '../models/Course';
import Dispute from '../models/Dispute';
import Orders, { DUPLICATE, ORDER, REFUNDED, UNPAID } from '../models/Orders';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { sumPaise } from '../utils/money';
import { inTransaction, isDuplicateKey } from '../utils/transaction';
import { adjustBalance, disputedPaise, orderPaise, permanentlyRecoveredPaise, refundedPaise, shareLost } from './ledger';

type Lifecycle = 'open' | 'won' | 'lost';
type Allocation = { order: ORDER; amountPaise: number };

/**
 * Stripe's many dispute statuses, reduced to the three that change anything here. Every "being
 * disputed" status is `open`; `warning_closed` means an early warning ended without a real
 * dispute, so nothing was taken — the same outcome as a win.
 */
const lifecycleOf = (stripeStatus: string): Lifecycle => {
  if (stripeStatus === 'lost') return 'lost';
  if (stripeStatus === 'won' || stripeStatus === 'warning_closed') return 'won';
  return 'open';
};

/** The disputed charge's payment, from the event if present, otherwise by reading the charge. */
const paymentIntentOf = async (dispute: Stripe.Dispute): Promise<string | undefined> => {
  const pi = dispute.payment_intent;
  if (pi) return typeof pi === 'string' ? pi : pi.id;
  const charge = dispute.charge;
  const chargeId = typeof charge === 'string' ? charge : charge?.id;
  if (!chargeId) return undefined;
  try {
    const resolved = (await stripe.charges.retrieve(chargeId)).payment_intent;
    return (typeof resolved === 'string' ? resolved : resolved?.id) ?? undefined;
  } catch {
    logger.error(`Dispute ${dispute.id}: could not read charge ${chargeId} to find its payment`);
    return undefined;
  }
};

/** Paise of the order that are still open to a new dispute: not refunded and not already disputed. */
const disputableLeft = (order: ORDER): number =>
  orderPaise(order) - refundedPaise(order) - disputedPaise(order, ['open', 'lost']);

/**
 * Decides which orders a dispute belongs to. A full chargeback covers every earning order of the
 * payment. A partial one is accepted only when it matches exactly one order, so a dispute never
 * revokes a course it cannot be shown to concern (the others in the same checkout keep access).
 */
const allocate = (amount: number, orders: ORDER[]): Allocation[] | null => {
  // A chargeback's amount is the original charge, even if part was already refunded. So it is
  // matched against what was charged (orderPaise), but only what is still recoverable is reserved
  // or lost (disputableLeft) — a refund and a dispute together never reverse more than the share.
  const active = orders.filter((order) => disputableLeft(order) > 0);
  if (active.length === 0) return null;
  if (amount === sumPaise(orders.map(orderPaise))) return active.map((order) => ({ order, amountPaise: disputableLeft(order) }));
  const matches = active.filter((order) => orderPaise(order) === amount);
  return matches.length === 1 ? [{ order: matches[0], amountPaise: disputableLeft(matches[0]) }] : null;
};

const entryAmount = (order: ORDER, disputeId: string): number =>
  (order.disputes ?? []).find((dispute) => dispute.disputeId === disputeId)?.amountPaise ?? 0;

/** Orders of the old version stored only the Checkout session, and a not-yet-processed order has
 * no payment id either. Both are found by resolving the payment back to its session. */
const findSessionId = async (paymentIntentId: string): Promise<string | undefined> => {
  if (await Orders.exists({ paymentIntentId })) return undefined;
  const { data } = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  return data[0]?.id;
};

/** Records a chargeback exactly once, however often or in whatever order Stripe reports it. */
export const recordDispute = async (event: Stripe.Event, dispute: Stripe.Dispute): Promise<void> => {
  const target = lifecycleOf(dispute.status);
  const amountPaise = dispute.amount; // Stripe sends minor units; for INR that is paise
  const paymentIntentId = await paymentIntentOf(dispute);
  if (!paymentIntentId) {
    logger.error(`Dispute ${dispute.id} names no payment; nothing was changed`);
    return;
  }

  const needsReview = async (tx: ClientSession) => {
    await Dispute.updateOne({ _id: dispute.id }, {
      $set: { paymentIntentId, amountPaise, reason: dispute.reason, status: 'needs_review', stripeStatus: dispute.status },
      $push: { history: { stripeStatus: dispute.status, at: new Date() } },
    }, { upsert: true, session: tx });
    logger.error(`Dispute ${dispute.id} of payment ${paymentIntentId} needs review: it matches no single set of orders`);
  };

  /** Pulls the student from the course's roster. Access is also gated server-side by the order. */
  const suspend = (order: ORDER, tx: ClientSession) =>
    Course.updateOne({ _id: order.courseId }, { $pull: { students: order.studentId } }, { session: tx });

  /** Re-adds the student, but only if the purchase is otherwise still valid. */
  const restore = async (order: ORDER, tx: ClientSession) => {
    const fresh = await Orders.findById(order._id).session(tx);
    if (fresh?.holdsCourse && !UNPAID.includes(fresh.status) && fresh.status !== REFUNDED && fresh.status !== DUPLICATE) {
      await Course.updateOne({ _id: order.courseId }, { $addToSet: { students: order.studentId } }, { session: tx });
    }
  };

  const applyOpen = async (allocations: Allocation[], tx: ClientSession) => {
    for (const { order, amountPaise: part } of allocations) {
      await Orders.updateOne({ _id: order._id },
        { $push: { disputes: { disputeId: dispute.id, amountPaise: part, status: 'open', date: new Date(dispute.created * 1000) } } },
        { session: tx });
      await suspend(order, tx); // reserved, not lost: no balance change yet
    }
  };

  /** Turns this dispute's open reservations on every affected order into a win or a loss. */
  const settle = async (outcome: 'won' | 'lost', tx: ClientSession): Promise<number> => {
    const orders = await Orders.find({ disputes: { $elemMatch: { disputeId: dispute.id, status: 'open' } } }).session(tx);
    let reversed = 0;
    for (const order of orders) {
      if (outcome === 'won') {
        await Orders.updateOne({ _id: order._id }, { $set: { 'disputes.$[d].status': 'won' } },
          { arrayFilters: [{ 'd.disputeId': dispute.id }], session: tx });
        await restore(order, tx);
        continue;
      }
      // Lost: the share of the disputed amount is gone for good. Layer it on top of refunds and any
      // earlier lost dispute, capped at the order, so the reversal is never counted twice.
      const part = entryAmount(order, dispute.id);
      const before = permanentlyRecoveredPaise(order);
      const after = Math.min(orderPaise(order), refundedPaise(order) + disputedPaise(order, ['lost']) + part);
      const lostShare = shareLost(order, after) - shareLost(order, before);
      reversed += lostShare;
      await adjustBalance(order.tutorId, -lostShare, tx);
      await Orders.updateOne({ _id: order._id }, { $set: { 'disputes.$[d].status': 'lost', holdsCourse: false } },
        { arrayFilters: [{ 'd.disputeId': dispute.id }], session: tx });
      await suspend(order, tx); // may already be suspended; $pull is idempotent
    }
    return reversed;
  };

  const save = (status: Lifecycle | 'needs_review', allocations: { orderId: string; amountPaise: number }[], reversedSharePaise: number, tx: ClientSession) =>
    Dispute.updateOne({ _id: dispute.id }, {
      $set: { paymentIntentId, amountPaise, reason: dispute.reason, status, stripeStatus: dispute.status, reversedSharePaise, allocations },
      $push: { history: { stripeStatus: dispute.status, at: new Date() } },
    }, { upsert: true, session: tx });

  const toRecords = (allocations: Allocation[]) => allocations.map(({ order, amountPaise: part }) => ({ orderId: String(order._id), amountPaise: part }));

  const sessionId = await findSessionId(paymentIntentId);

  try {
    await inTransaction(async (tx) => {
    const existing = await Dispute.findById(dispute.id).session(tx);

    // A decided dispute is final: later or repeated events only extend the audit trail.
    if (existing && (existing.status === 'won' || existing.status === 'lost')) {
      await Dispute.updateOne({ _id: dispute.id }, { $push: { history: { stripeStatus: dispute.status, at: new Date() } } }, { session: tx });
      return;
    }
    // Already open and still open: a duplicate delivery. Nothing to apply.
    if (existing?.status === 'open' && target === 'open') {
      await Dispute.updateOne({ _id: dispute.id }, { $set: { stripeStatus: dispute.status }, $push: { history: { stripeStatus: dispute.status, at: new Date() } } }, { session: tx });
      return;
    }

    if (existing?.status === 'open') {
      // open -> won/lost: settle what was already reserved.
      const reversed = await settle(target as 'won' | 'lost', tx);
      await save(target, existing.allocations ?? [], reversed, tx);
      return;
    }

    // First time we apply anything (no record, or a needs_review that can be retried). Reconcile
    // against the payment's orders now.
    const orders = await Orders.find(sessionId ? { sessionId } : { paymentIntentId }).sort({ createdAt: 1, _id: 1 }).session(tx);
    if (orders.some((order) => order.status === 'pending')) {
      throw new AppError(409, `Dispute ${dispute.id} arrived before its payment was processed`); // Stripe retries
    }
    const earning = orders.filter((order) => !UNPAID.includes(order.status) && order.status !== DUPLICATE && order.status !== REFUNDED);
    const allocations = allocate(amountPaise, earning);
    if (!allocations) return needsReview(tx);

    await applyOpen(allocations, tx);
    const reversed = target === 'open' ? 0 : await settle(target as 'won' | 'lost', tx);
    await save(target, toRecords(allocations), reversed, tx);
    });
  } catch (error) {
    // Two deliveries of the same dispute raced to create its record. The one that lost rolled back
    // entirely; the winner applied everything. Treat the loss as the no-op it is.
    if (isDuplicateKey(error)) return;
    throw error;
  }
};
