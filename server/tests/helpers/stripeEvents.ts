import Stripe from 'stripe';
import { testEnv } from './testEnv';

const stripe = new Stripe(testEnv.STRIPE_SECRET_KEY);

export const STUDENT_ID = 'b'.repeat(24);
export const COURSE_ID = '1'.repeat(24);
export const TUTOR_ID = 'a'.repeat(24);

export const CHECKOUT_ID = '00000000-0000-4000-8000-000000000001';

type Metadata = Record<string, string>;

export const checkoutCompleted = (metadata: Metadata, session = {}) => ({
  id: 'evt_test_1',
  object: 'event',
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_1', object: 'checkout.session', payment_status: 'paid', currency: 'inr', amount_total: 50000,
      metadata, ...session,
    },
  },
});

/** A payment of 500 rupees for the pending order of `CHECKOUT_ID`. */
export const coursePurchase = (session = {}) =>
  checkoutCompleted({ type: 'course_purchase', checkoutId: CHECKOUT_ID }, session);

export const instructorPayout = (amount: string) =>
  checkoutCompleted({ type: 'instructor_payout', email: 'tutor@example.test', amount });

/** Signs exactly as Stripe does. No network call is made. */
export const sign = (
  payload: string,
  { secret = testEnv.STRIPE_WEBHOOK_SECRET, timestamp }: { secret?: string; timestamp?: number } = {},
) => stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
