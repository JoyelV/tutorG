import mongoose, { Schema } from 'mongoose';
import { Role } from '../services/accountService';

/** A link sent by email. Only the hash of its token is stored, so a copy of the database opens nothing. */
export interface IEmailToken {
  /** SHA-256 of the token. */
  _id: string;
  purpose: 'password-reset' | 'email-change';
  accountId: mongoose.Types.ObjectId;
  role: Role;
  /** The address the link was sent to. */
  email: string;
  expiresAt: Date;
}

const emailTokenSchema = new Schema<IEmailToken>({
  _id: { type: String, required: true },
  purpose: { type: String, required: true, enum: ['password-reset', 'email-change'] },
  accountId: { type: Schema.Types.ObjectId, required: true, index: true },
  role: { type: String, required: true },
  email: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export default mongoose.model<IEmailToken>('EmailToken', emailTokenSchema);
