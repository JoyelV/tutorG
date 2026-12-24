import { z } from 'zod';
import { toPaise } from '../utils/money';

const isPositiveAmount = (rupees: string): boolean => {
  try {
    return toPaise(rupees) > 0;
  } catch {
    return false;
  }
};

export const simulatedPayoutSchema = z.object({
  body: z.object({
    /** Rupees, as text, so that no decimals are lost on the way. */
    amount: z.string().refine(isPositiveAmount, 'Enter an amount above zero with at most two decimals'),
    requestId: z.uuid(),
  }),
});
