import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/);

/** The parts of a Stripe event this application relies on. */
export const stripeEventSchema = z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    data: z.object({ object: z.looseObject({}) }),
});

/** `metadata.cartItems` of a course purchase, after JSON parsing. */
export const purchasedItemsSchema = z
    .array(z.object({ courseId: objectId, studentId: objectId }))
    .min(1);
