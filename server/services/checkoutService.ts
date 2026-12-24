import { randomUUID } from 'crypto';
import { CURRENCY, STRIPE_LIMITS, stripe } from '../config/stripe';
import { ICourse } from '../entities/ICourse';
import Course from '../models/Course';
import Orders, { PAID } from '../models/Orders';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { sumPaise, toPaise, toRupees } from '../utils/money';
import { inTransaction, isDuplicateKey } from '../utils/transaction';
import { closeOrders } from './fulfilmentService';

const ON_SALE = { status: 'published', isApproved: true } as const;
const notAvailable = () => new AppError(409, 'A course in your cart is no longer available. Remove it and try again.');

type Line = { course: ICourse; paise: number };

/** Looks up what the student asked for. The whole cart is refused if any part of it cannot be sold. */
const priceCourses = async (studentId: string, courseIds: string[]): Promise<Line[]> => {
  const found = await Course.find({ _id: { $in: courseIds }, ...ON_SALE });
  const byId = new Map(found.map((course) => [String(course._id), course]));

  const lines = courseIds.map((courseId) => {
    const course = byId.get(courseId);
    if (!course) {
      throw notAvailable();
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

  const total = sumPaise(lines.map((line) => line.paise));
  if (total > STRIPE_LIMITS.maxPaise || (total > 0 && total < STRIPE_LIMITS.minPaise)) {
    throw new AppError(400, `The total must be between ₹${toRupees(STRIPE_LIMITS.minPaise)} and ₹${toRupees(STRIPE_LIMITS.maxPaise)}`);
  }
  return lines;
};

const isExpired = async (sessionId: string): Promise<boolean> => {
  try {
    await stripe.checkout.sessions.expire(sessionId);
    return true;
  } catch {
    // Stripe refuses unless the session is open, so its state tells what happened.
    const { status } = await stripe.checkout.sessions.retrieve(sessionId);
    if (status === 'open') throw new Error(`Session ${sessionId} is still open`);
    return status === 'expired';
  }
};

/**
 * Closes the student's earlier unpaid checkouts of these courses, for example in another tab.
 * Stripe decides: a session can be expired or paid, never both. So once it is expired, the old
 * page cannot take money any more, and a new one may be opened.
 */
const closeEarlierCheckouts = async (studentId: string, courseIds: string[]): Promise<void> => {
  const open = await Orders.find({ studentId, courseId: { $in: courseIds }, status: 'pending' });
  const checkouts = new Map(open.map((order) => [order.checkoutId, order.sessionId]));

  for (const [checkoutId, sessionId] of checkouts) {
    if (!checkoutId) continue;
    if (!sessionId) {
      await abandonUnopened(checkoutId);
      continue;
    }
    let expired: boolean;
    try {
      expired = await isExpired(sessionId);
    } catch (error) {
      logger.error(`Earlier checkout ${checkoutId} could not be closed:`, error);
      throw new AppError(502, 'Payment could not be started. Please try again.');
    }
    if (!expired) throw new AppError(409, 'Your payment for a course in this cart is being confirmed. Please check your courses in a minute.');
    await closeOrders(checkoutId, 'expired');
  }
};

/**
 * Closes a checkout without a saved session: its server died, or is talking to Stripe right now.
 * Nobody has its payment link yet, and `startCheckout` hands the link out only if it can still
 * save the session on every order. One of the two succeeds.
 */
const abandonUnopened = (checkoutId: string): Promise<void> => inTransaction(async (tx) => {
  const { matchedCount } = await Orders.updateMany(
    { checkoutId, status: 'pending', sessionId: { $exists: false } }, { status: 'expired', holdsCourse: false }, { session: tx },
  );
  const total = await Orders.countDocuments({ checkoutId }).session(tx);
  if (matchedCount !== total) throw openedElsewhere();
});

/**
 * Closes payments of a course that were abandoned more than a day ago, in case Stripe's "expired"
 * event never arrived. Stripe is asked first: the student may have paid, and only our side is late.
 */
export const closeAbandonedCheckouts = async (courseId: string): Promise<void> => {
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
  const old = await Orders.find({ courseId, status: 'pending', createdAt: { $lt: dayAgo } });
  for (const { checkoutId, sessionId } of old) {
    if (!checkoutId) continue;
    try {
      if (!sessionId) await abandonUnopened(checkoutId);
      else if ((await stripe.checkout.sessions.retrieve(sessionId)).status === 'expired') await closeOrders(checkoutId, 'expired');
    } catch (error) {
      logger.error(`Abandoned checkout ${checkoutId} could not be closed:`, error); // it stays pending
    }
  }
};

const openedElsewhere = () =>
  new AppError(409, 'A payment for a course in this cart was just started in another window. Please try again.');

/** Saves all pending orders or none. The unique index refuses a second open order for a course. */
const saveOrders = async (studentId: string, checkoutId: string, lines: Line[]): Promise<void> => {
  const orders = lines.map(({ course, paise }) => ({
    studentId,
    courseId: course._id,
    tutorId: course.instructorId,
    amount: toRupees(paise),
    paymentMethod: 'Stripe',
    status: 'pending',
    checkoutId,
    holdsCourse: true,
  }));
  try {
    await inTransaction(async (tx) => {
      // Changing the course makes a deletion at the same moment conflict with this transaction.
      const { matchedCount } = await Course.updateMany(
        { _id: { $in: orders.map((order) => order.courseId) }, ...ON_SALE }, { $inc: { checkouts: 1 } }, { session: tx },
      );
      if (matchedCount !== orders.length) throw notAvailable();
      await Orders.insertMany(orders, { session: tx });
    });
  } catch (error) {
    throw isDuplicateKey(error) ? openedElsewhere() : error;
  }
};

/**
 * Saves the order first and opens the payment second. The pending orders are the server's own
 * record of what is being bought and for how much, so a payment can be checked against them.
 */
export const startCheckout = async (studentId: string, courseIds: string[]): Promise<string | null> => {
  const lines = await priceCourses(studentId, courseIds);
  await closeEarlierCheckouts(studentId, courseIds);
  const checkoutId = randomUUID();
  await saveOrders(studentId, checkoutId, lines);

  let sessionId: string | undefined;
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

    sessionId = session.id;
    const { matchedCount } = await Orders.updateMany({ checkoutId, status: 'pending' }, { sessionId });
    if (matchedCount !== lines.length) throw openedElsewhere();
    return session.url;
  } catch (error) {
    // The student never receives the payment link, so these orders can no longer be paid.
    if (sessionId) await stripe.checkout.sessions.expire(sessionId).catch(() => undefined);
    await closeOrders(checkoutId, 'failed');
    if (error instanceof AppError) throw error;
    logger.error(`Checkout ${checkoutId} could not be started:`, error);
    throw new AppError(502, 'Payment could not be started. Please try again.');
  }
};
