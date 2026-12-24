import mongoose, { Schema } from 'mongoose';
import { Role } from '../services/accountService';

/** One login on one device. Deleting it ends that login at once. */
export interface ISession {
  _id: string;
  accountId: mongoose.Types.ObjectId;
  role: Role;
  /** SHA-256 of the only refresh secret that still works. */
  refreshHash: string;
  /** The secret before it, accepted for a moment: see refreshSession. */
  previousHash?: string;
  rotatedAt?: Date;
  expiresAt: Date;
}

const sessionSchema = new Schema<ISession>({
  _id: { type: String, required: true },
  accountId: { type: Schema.Types.ObjectId, required: true, index: true },
  role: { type: String, required: true },
  refreshHash: { type: String, required: true },
  previousHash: { type: String },
  rotatedAt: { type: Date },
  // MongoDB removes expired documents within about a minute. Queries still check the time.
  expiresAt: { type: Date, required: true, expires: 0 },
});

export default mongoose.model<ISession>('Session', sessionSchema);
