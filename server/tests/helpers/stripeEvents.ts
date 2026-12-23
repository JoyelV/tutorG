import Stripe from 'stripe';
import { testEnv } from './testEnv';

const stripe = new Stripe(testEnv.STRIPE_SECRET_KEY);

export const STUDENT_ID = 'b'.repeat(24);
export const COURSE_ID = '1'.repeat(24);
export const TUTOR_ID = 'a'.repeat(24);

type Metadata = Record<string, string>;

export const checkoutCompleted = (metadata: Metadata) => ({
  id: 'evt_test_1',
  object: 'event',
  type: 'checkout.session.completed',
  data: { object: { id: 'cs_test_1', object: 'checkout.session', payment_status: 'paid', metadata } },
});

export const coursePurchase = () =>
  checkoutCompleted({
    type: 'course_purchase',
    cartItems: JSON.stringify([{ courseId: COURSE_ID, studentId: STUDENT_ID }]),
  });

export const instructorPayout = (amount: string) =>
  checkoutCompleted({ type: 'instructor_payout', email: 'tutor@example.test', amount });

/** Signs exactly as Stripe does. No network call is made. */
export const sign = (
  payload: string,
  { secret = testEnv.STRIPE_WEBHOOK_SECRET, timestamp }: { secret?: string; timestamp?: number } = {},
) => stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
