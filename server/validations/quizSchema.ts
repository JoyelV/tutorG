import { z } from 'zod';

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, 'Invalid id');

/**
 * A quiz attempt. `validate` keeps only these fields, so a client cannot smuggle in a score, a
 * correct-answer flag or a completion status — those are decided on the server. `answer` is a
 * single string, so a multi-select payload (an array) is rejected before the controller.
 */
export const quizAttemptSchema = z.object({
  body: z.object({
    quizId: objectId,
    answers: z
      .array(
        z.object({
          questionId: objectId,
          answer: z.string().min(1).max(500),
        }),
      )
      .min(1, 'At least one answer is required')
      .max(200, 'Too many answers'),
  }),
});
