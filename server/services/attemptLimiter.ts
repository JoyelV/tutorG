import AttemptCounter from '../models/AttemptCounter';
import { AppError } from '../utils/AppError';
import { sha256 } from '../utils/secrets';
import { isDuplicateKey } from '../utils/transaction';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

const add = (key: string, windowMs: number) => {
  const now = new Date();
  const running = { $gt: ['$expiresAt', now] };
  return AttemptCounter.findOneAndUpdate(
    { _id: sha256(key) },
    [{
      $set: {
        count: { $cond: [running, { $add: ['$count', 1] }, 1] },
        expiresAt: { $cond: [running, '$expiresAt', new Date(now.getTime() + windowMs)] },
      },
    }],
    { upsert: true, new: true },
  );
};

/**
 * Counts one attempt and refuses it if there were too many in the current window.
 *
 * Call it before the attempt, not after a failure: guesses sent at the same moment would otherwise
 * all pass. The count is one atomic update in the database, so it also holds after a restart and
 * across several servers.
 */
export const countAttempt = async (key: string, limit: number, windowMs: number): Promise<void> => {
  const counter = await add(key, windowMs).catch((error) => {
    // Two first attempts at once both tried to create the counter.
    if (isDuplicateKey(error)) return add(key, windowMs);
    throw error;
  });
  if (counter!.count > limit) throw new AppError(429, 'Too many attempts. Please try again later.');
};

/** For an attempt that turned out to be legitimate. */
export const uncountAttempt = async (key: string): Promise<void> => {
  await AttemptCounter.updateOne({ _id: sha256(key), count: { $gt: 0 } }, { $inc: { count: -1 } });
};

export const clearAttempts = async (key: string): Promise<void> => {
  await AttemptCounter.deleteOne({ _id: sha256(key) });
};
