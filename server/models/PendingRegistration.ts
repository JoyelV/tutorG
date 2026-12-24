import mongoose, { Schema } from 'mongoose';

/** Someone who has asked to register and has not yet shown that the email address is theirs. */
export interface IPendingRegistration {
  /** SHA-256 of an id that only the browser that is registering knows. */
  _id: string;
  username: string;
  email: string;
  passwordHash: string;
  /** SHA-256 of that id and the emailed code together, so the code cannot be worked out from here. */
  codeHash: string;
  attemptsLeft: number;
  expiresAt: Date;
}

const pendingRegistrationSchema = new Schema<IPendingRegistration>({
  _id: { type: String, required: true },
  username: { type: String, required: true },
  email: { type: String, required: true },
  passwordHash: { type: String, required: true },
  codeHash: { type: String, required: true },
  attemptsLeft: { type: Number, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export default mongoose.model<IPendingRegistration>('PendingRegistration', pendingRegistrationSchema);
