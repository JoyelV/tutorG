import Stripe from 'stripe';

if (!process.env.STRIPE_SECRET_KEY) {
  throw new Error('Stripe secret key not provided');
}

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2024-11-20.acacia' });

export const CURRENCY = 'inr';

/** Limits Stripe puts on one Checkout payment in Indian rupees. A total of zero is also allowed. */
export const STRIPE_LIMITS = { items: 100, minPaise: 50, maxPaise: 99_999_999 };
