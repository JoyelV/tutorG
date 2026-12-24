import { ClientSession, Types } from 'mongoose';
import Instructor from '../models/Instructor';
import { ORDER, REFUNDED } from '../models/Orders';
import { shareOfPaise, sumPaise, toPaise, toRupees } from '../utils/money';

/** What an instructor earns of every sale. */
export const INSTRUCTOR_SHARE_PERCENT = 20;

/** Older versions could store fractions of a paise. Those are read rounded, never rewritten. */
export const orderPaise = (order: Pick<ORDER, 'amount'>): number => {
  try {
    return toPaise(order.amount);
  } catch {
    return Math.round(order.amount * 100);
  }
};

/** Saved with the order when it is paid, so a later change of the percentage leaves it alone. */
export const orderShare = (order: Pick<ORDER, 'amount' | 'instructorSharePaise'>): number =>
  order.instructorSharePaise ?? shareOfPaise(orderPaise(order), INSTRUCTOR_SHARE_PERCENT);

export const refundedPaise = (order: Pick<ORDER, 'refunds'>): number =>
  sumPaise((order.refunds ?? []).map((refund) => refund.amountPaise));

/** Paise of this order's charge accounted for by disputes in any of the given states. */
export const disputedPaise = (order: Pick<ORDER, 'disputes'>, states: Array<'open' | 'lost' | 'won'>): number =>
  sumPaise((order.disputes ?? []).filter((dispute) => states.includes(dispute.status)).map((dispute) => dispute.amountPaise));

/**
 * Paise of the order that are gone for good: refunded, plus disputes lost. Refunds and lost
 * disputes share one cap (the order total), so the two can never reverse more than was paid.
 */
export const permanentlyRecoveredPaise = (order: Pick<ORDER, 'amount' | 'refunds' | 'disputes'>): number =>
  Math.min(orderPaise(order), refundedPaise(order) + disputedPaise(order, ['lost']));

/**
 * How much of the share is lost once `refunded` paise of the order have been returned. It is
 * always worked out from the total, so that several partial refunds add up to exactly the share.
 */
export const shareLost = (order: Pick<ORDER, 'amount' | 'instructorSharePaise'>, refunded: number): number => {
  const [paid, share] = [orderPaise(order), orderShare(order)];
  return paid === 0 ? 0 : share - Math.round((share * (paid - refunded)) / paid);
};

/**
 * Splits paid orders (oldest first) into sales that earn, and repeats that do not. Older versions
 * could save one payment twice, or sell a course twice to one student.
 */
export const splitRepeats = <T extends Pick<ORDER, 'studentId' | 'courseId' | 'sessionId' | 'status'>>(orders: T[]) => {
  const seen = new Set<string>();
  const sales: T[] = [];
  const repeats: T[] = [];
  for (const order of orders) {
    const keys = order.sessionId ? [`payment:${order.sessionId}:${order.courseId}:${order.studentId}`] : [];
    // After a refund, the student may buy the course again.
    if (order.status !== REFUNDED) keys.push(`owned:${order.courseId}:${order.studentId}`);
    (keys.some((key) => seen.has(key)) ? repeats : sales).push(order);
    keys.forEach((key) => seen.add(key));
  }
  return { sales, repeats };
};

/**
 * Changes the stored balance, inside the transaction that records the reason. The balance is
 * stored in rupees, so the database rounds it in the same atomic update: repeated decimal
 * additions would otherwise drift by fractions of a paise.
 */
export const adjustBalance = async (instructorId: unknown, deltaPaise: number, tx: ClientSession): Promise<boolean> => {
  const { matchedCount } = await Instructor.updateOne(
    { _id: instructorId as Types.ObjectId },
    [{ $set: { currentBalance: { $round: [{ $add: [{ $ifNull: ['$currentBalance', 0] }, toRupees(deltaPaise)] }, 2] } } }],
    { session: tx },
  );
  return matchedCount === 1;
};
