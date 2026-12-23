import { z } from 'zod';

/** The parts of a Stripe event this application relies on. */
export const stripeEventSchema = z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    data: z.object({ object: z.looseObject({}) }),
});
