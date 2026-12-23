import { z } from 'zod';
import { STRIPE_LIMITS } from '../config/stripe';

/**
 * A checkout request says which courses to buy and nothing else. Prices, titles, discounts and
 * totals in the request are dropped by `validate`; the server looks them up or works them out.
 */
export const checkoutSchema = z.object({
  body: z.object({
    cartItems: z
      .array(z.object({
        courseId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid course ID').toLowerCase(),
        quantity: z.literal(1, { error: 'A course can only be bought once' }).optional(),
      }))
      .min(1, 'Your cart is empty')
      .max(STRIPE_LIMITS.items, `You can buy at most ${STRIPE_LIMITS.items} courses at a time`)
      .refine((items) => new Set(items.map((item) => item.courseId)).size === items.length, {
        error: 'A course is in the cart twice',
      }),
  }),
});
