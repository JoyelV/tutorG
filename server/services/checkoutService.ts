import { randomUUID } from 'crypto';
import Stripe from 'stripe';
import { STRIPE_LIMITS, stripe } from '../config/stripe';
import CartModel from '../models/Cart';
import Course from '../models/Course';
import Instructor from '../models/Instructor';
import Orders, { ORDER, PAID } from '../models/Orders';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { shareOfPaise, toPaise, toRupees } from '../utils/money';
import { socketService } from '../utils/socketService';

const CURRENCY = 'inr';
const INSTRUCTOR_SHARE_PERCENT = 20;

const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

/** Looks up what the student asked for. The whole cart is refused if any part of it cannot be sold. */
const priceCourses = async (studentId: string, courseIds: string[]) => {
  const found = await Course.find({ _id: { $in: courseIds }, status: 'published', isApproved: true });
  const byId = new Map(found.map((course) => [String(course._id), course]));

  const lines = courseIds.map((courseId) => {
    const course = byId.get(courseId);
    if (!course) {
      throw new AppError(409, 'A course in your cart is no longer available. Remove it and try again.');
    }
    try {
      return { course, paise: toPaise(course.courseFee) };
    } catch {
      logger.error(`Course ${courseId} cannot be sold: its fee is not a whole number of paise`);
      throw new AppError(409, `"${course.title}" cannot be bought at the moment.`);
    }
  });

  const [owned] = await Orders.find({ studentId, courseId: { $in: courseIds }, ...PAID });
  if (owned) {
    throw new AppError(409, `You already own "${byId.get(String(owned.courseId))?.title}". Remove it and try again.`);
  }

  const total = sum(lines.map((line) => line.paise));
  if (total > STRIPE_LIMITS.maxPaise || (total > 0 && total < STRIPE_LIMITS.minPaise)) {
    throw new AppError(400, `The total must be between ₹${toRupees(STRIPE_LIMITS.minPaise)} and ₹${toRupees(STRIPE_LIMITS.maxPaise)}`);
  }
  return lines;
};

/**
 * Saves the order first and opens the payment second. The pending orders are the server's own
 * record of what is being bought and for how much, so a payment can be checked against them.
 */
export const startCheckout = async (studentId: string, courseIds: string[]): Promise<string | null> => {
  const lines = await priceCourses(studentId, courseIds);
  const checkoutId = randomUUID();

  await Orders.insertMany(lines.map(({ course, paise }) => ({
    studentId,
    courseId: course._id,
    tutorId: course.instructorId,
    amount: toRupees(paise),
    paymentMethod: 'Stripe',
    status: 'pending',
    checkoutId,
  })));

  try {
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: lines.map(({ course, paise }) => ({
        price_data: {
          currency: CURRENCY,
          product_data: {
            name: course.title,
            images: course.thumbnail ? [course.thumbnail] : [],
            metadata: { courseId: String(course._id) },
          },
          unit_amount: paise,
        },
        quantity: 1,
      })),
      mode: 'payment',
      billing_address_collection: 'auto',
      success_url: `${process.env.CLIENT_URL}/paymentSuccess?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.CLIENT_URL}/cart`,
      // Only a reference. Stripe allows 500 characters per value, too few for a list of courses.
      metadata: { type: 'course_purchase', checkoutId },
    }, { idempotencyKey: checkoutId });

    await Orders.updateMany({ checkoutId }, { sessionId: session.id });
    return session.url;
  } catch (error) {
    logger.error(`Checkout ${checkoutId} could not be started:`, error);
    // The student never receives a payment link, so these orders can no longer be paid.
    await Orders.updateMany({ checkoutId, status: 'pending' }, { status: 'failed' });
    throw new AppError(502, 'Payment could not be started. Please try again.');
  }
};

const refuse = (session: Stripe.Checkout.Session, reason: string): never => {
  logger.error(`Stripe webhook rejected: ${reason} on session ${session.id}`);
  throw new AppError(400, 'Invalid webhook request');
};

/** Every step may safely run again, except the last one, which credits the instructor. */
const fulfilOrder = async (order: ORDER, sessionId: string) => {
  const course = await Course.findById(order.courseId);
  if (!course) throw new AppError(404, 'Course not found in purchase flow');
  const instructor = await Instructor.findById(order.tutorId);
  if (!instructor) throw new AppError(404, 'Instructor not found for earnings update');

  // Only one delivery of the event can move an order out of `pending`.
  const claimed = await Orders.findOneAndUpdate(
    { _id: order._id, status: 'pending' }, { status: 'completed', sessionId }, { new: true },
  );
  if (!claimed) {
    logger.warn(`Order ${order._id} was not pending; nothing was changed`);
    return;
  }

  try {
    await Course.findByIdAndUpdate(order.courseId, { $addToSet: { students: order.studentId } });
    await CartModel.findOneAndDelete({ user: order.studentId, course: order.courseId });

    const share = shareOfPaise(toPaise(order.amount), INSTRUCTOR_SHARE_PERCENT);
    // Rounding here removes the error that older floating-point sums left in the balance.
    const balance = Math.round((instructor.currentBalance as number) * 100);
    instructor.currentBalance = toRupees(balance + share);
    await instructor.save();
  } catch (error) {
    // Lets Stripe's next delivery try again.
    await Orders.updateOne({ _id: order._id }, { status: 'pending' });
    throw error;
  }

  socketService.emitNotification(String(order.tutorId), {
    title: 'New Student Enrollment!',
    message: `A new student has enrolled in your course "${course.title}".`,
    type: 'info',
  });
};

/** Completes the pending orders of a paid checkout, at the price they were saved with. */
export const completeCheckout = async (session: Stripe.Checkout.Session): Promise<void> => {
  const checkoutId = session.metadata?.checkoutId;
  const orders = checkoutId ? await Orders.find({ checkoutId }) : [];
  if (orders.length === 0) return refuse(session, 'no matching checkout');
  if (session.payment_status === 'unpaid') return refuse(session, 'payment not received');

  const expected = sum(orders.map((order) => toPaise(order.amount)));
  if (session.currency !== CURRENCY || session.amount_total !== expected) {
    return refuse(session, `expected ${expected} ${CURRENCY}, received ${session.amount_total} ${session.currency}`);
  }

  // One at a time: two courses by the same instructor both change that instructor's balance.
  for (const order of orders) await fulfilOrder(order, session.id);
};

/** Stripe closes an unpaid session after a day. */
export const expireCheckout = async (session: Stripe.Checkout.Session): Promise<void> => {
  const checkoutId = session.metadata?.checkoutId;
  if (checkoutId) await Orders.updateMany({ checkoutId, status: 'pending' }, { status: 'expired' });
};
