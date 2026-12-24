import { ClientSession } from 'mongoose';
import Stripe from 'stripe';
import { CURRENCY } from '../config/stripe';
import CartModel from '../models/Cart';
import Course from '../models/Course';
import Instructor from '../models/Instructor';
import Orders, { ORDER, PAID, UNPAID } from '../models/Orders';
import StripeEvent from '../models/StripeEvent';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { shareOfPaise, sumPaise, toPaise, toRupees } from '../utils/money';
import { socketService } from '../utils/socketService';
import { inTransaction } from '../utils/transaction';

const INSTRUCTOR_SHARE_PERCENT = 20;

type Payment = { sessionId: string; paymentIntentId?: string };
type Outcome = { order: ORDER; courseTitle?: string };

const refuse = (session: Stripe.Checkout.Session, reason: string): never => {
  logger.error(`Stripe webhook rejected: ${reason} on session ${session.id}`);
  throw new AppError(400, 'Invalid webhook request');
};

/** Checks what Stripe collected against the orders saved before the payment. */
const verifyPayment = (session: Stripe.Checkout.Session, orders: ORDER[]): void => {
  if (orders.length === 0) refuse(session, 'no matching checkout');
  if (orders.some((order) => order.sessionId && order.sessionId !== session.id)) {
    refuse(session, 'the checkout belongs to another session');
  }
  const expected = sumPaise(orders.map((order) => toPaise(order.amount)));
  if (session.currency !== CURRENCY || session.amount_total !== expected) {
    refuse(session, `expected ${expected} ${CURRENCY}, received ${session.amount_total} ${session.currency}`);
  }
  const settled = session.payment_status === 'paid' || (session.payment_status === 'no_payment_required' && expected === 0);
  if (!settled) refuse(session, 'payment not received');
};

/**
 * Rounds inside the database, in the same atomic update: the balance is stored in rupees, and
 * repeated decimal additions would otherwise drift by fractions of a paise.
 */
const creditInstructor = async (order: ORDER, tx: ClientSession): Promise<boolean> => {
  const share = toRupees(shareOfPaise(toPaise(order.amount), INSTRUCTOR_SHARE_PERCENT));
  const { matchedCount } = await Instructor.updateOne(
    { _id: order.tutorId },
    [{ $set: { currentBalance: { $round: [{ $add: [{ $ifNull: ['$currentBalance', 0] }, share] }, 2] } } }],
    { session: tx },
  );
  return matchedCount === 1;
};

const fulfilOrder = async (order: ORDER, payment: Payment, tx: ClientSession): Promise<Outcome> => {
  const { _id, studentId, courseId } = order;
  const cannotFulfil = (reason: string) =>
    new AppError(409, `Paid order ${_id} (payment ${payment.paymentIntentId}) cannot be fulfilled: ${reason}`);

  // Checkout prevents this. If it still happens, the student has paid twice for one course.
  if (await Orders.exists({ _id: { $ne: _id }, studentId, courseId, ...PAID }).session(tx)) {
    await Orders.updateOne({ _id }, { ...payment, status: 'duplicate', holdsCourse: false }, { session: tx });
    return { order };
  }

  await Orders.updateOne({ _id }, { ...payment, status: 'completed', holdsCourse: true }, { session: tx });
  const course = await Course.findByIdAndUpdate(courseId, { $addToSet: { students: studentId } }, { session: tx });
  if (!course) throw cannotFulfil('its course no longer exists');
  await CartModel.deleteOne({ user: studentId, course: courseId }, { session: tx });
  if (!(await creditInstructor(order, tx))) throw cannotFulfil('its instructor no longer exists');
  return { order, courseTitle: course.title };
};

/**
 * Fulfils a paid checkout exactly once, at the price its orders were saved with.
 *
 * Everything happens in one transaction. If the server dies or anything fails, nothing was
 * changed, and Stripe's next delivery starts from the beginning.
 */
export const completeCheckout = async (event: Stripe.Event, session: Stripe.Checkout.Session): Promise<void> => {
  const checkoutId = session.metadata?.checkoutId;
  if (!checkoutId) return refuse(session, 'no matching checkout');
  const paymentIntent = session.payment_intent;
  const paymentIntentId = typeof paymentIntent === 'string' ? paymentIntent : paymentIntent?.id;
  const payment: Payment = { sessionId: session.id, ...(paymentIntentId && { paymentIntentId }) };

  const outcomes = await inTransaction(async (tx) => {
    if (await StripeEvent.exists({ _id: event.id }).session(tx)) return [];

    const orders = await Orders.find({ checkoutId }).session(tx);
    verifyPayment(session, orders);
    await StripeEvent.create([{ _id: event.id, type: event.type, checkoutId }], { session: tx });

    const done: Outcome[] = [];
    // Stripe may report one payment in several events, so finished orders are left alone.
    for (const order of orders.filter(({ status }) => UNPAID.includes(status))) {
      done.push(await fulfilOrder(order, payment, tx));
    }
    return done;
  });

  // Only now is anything certain. A crash here loses a notification, never money.
  for (const { order, courseTitle } of outcomes) {
    if (courseTitle === undefined) {
      if (order.amount > 0) logger.error(`Refund needed: order ${order._id} (₹${order.amount}, payment ${paymentIntentId}) bought a course the student already owns`);
      continue;
    }
    socketService.emitNotification(String(order.tutorId), {
      title: 'New Student Enrollment!',
      message: `A new student has enrolled in your course "${courseTitle}".`,
      type: 'info',
    });
  }
};

/** Closes orders that were not paid, which lets the student buy those courses again. */
export const closeOrders = async (checkoutId: string, status: 'expired' | 'failed'): Promise<void> => {
  await Orders.updateMany({ checkoutId, status: 'pending' }, { status, holdsCourse: false });
};

/** Stripe closes an unpaid session after a day. */
export const expireCheckout = async (session: Stripe.Checkout.Session): Promise<void> => {
  const checkoutId = session.metadata?.checkoutId;
  if (checkoutId) await closeOrders(checkoutId, 'expired');
};
