import UserQuizResponse from '../models/UserQuizResponse';
import { isDuplicateKey } from '../utils/transaction';

/** The most times a student may attempt one quiz. */
export const MAX_QUIZ_ATTEMPTS = 5;

export class UserQuizResponseRepository {
  /**
   * Records one server-scored attempt, atomically. One row per (quiz, student) via the unique
   * index, `$inc` for the attempt count under a `$lt` limit guard, so concurrent submissions can
   * never create a duplicate row or push the count past the limit. Returns 'max' once the limit is
   * reached. The score is passed in already computed on the server — it is never taken from the client.
   */
  async recordAttempt(
    quizId: string,
    userId: string,
    answers: { questionId: string; answer: string }[],
    score: number,
  ): Promise<{ attempts: number } | 'max'> {
    for (let i = 0; i < 4; i++) {
      try {
        const doc = await UserQuizResponse.findOneAndUpdate(
          { quizId, userId, attempts: { $lt: MAX_QUIZ_ATTEMPTS } },
          { $set: { answers, score }, $inc: { attempts: 1 } },
          { upsert: true, new: true },
        );
        return { attempts: doc!.attempts };
      } catch (error) {
        if (isDuplicateKey(error)) {
          // Either the limit is reached (the $lt guard excluded the row, so the upsert tried to
          // insert a second one) or a concurrent first attempt won the insert. Tell them apart.
          const existing = await UserQuizResponse.findOne({ quizId, userId });
          if (existing && existing.attempts >= MAX_QUIZ_ATTEMPTS) return 'max';
          continue; // the row now exists; retry as an update
        }
        throw error;
      }
    }
    return 'max';
  }
}
