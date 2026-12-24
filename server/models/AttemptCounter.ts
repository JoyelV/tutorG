import mongoose, { Schema } from 'mongoose';

/** How often something was tried in the current time window: see attemptLimiter. */
export interface IAttemptCounter {
  /** SHA-256 of what is limited, so that no address someone typed is stored. */
  _id: string;
  count: number;
  expiresAt: Date;
}

const attemptCounterSchema = new Schema<IAttemptCounter>({
  _id: { type: String, required: true },
  count: { type: Number, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export default mongoose.model<IAttemptCounter>('AttemptCounter', attemptCounterSchema);
