import mongoose, { Schema } from 'mongoose';

/**
 * A payout that exists only inside TutorG: it lowers the available balance, but no money has been
 * sent to anyone. A real bank transfer must get a model of its own, never reuse this one.
 */
export interface ISimulatedPayout {
  _id: mongoose.Types.ObjectId;
  instructorId: mongoose.Types.ObjectId;
  /** Chosen by the client, so that repeating a request does not repeat the payout. */
  requestId: string;
  amountPaise: number;
  createdAt: Date;
}

const simulatedPayoutSchema = new Schema<ISimulatedPayout>({
  instructorId: { type: Schema.Types.ObjectId, ref: 'Instructor', required: true },
  requestId: { type: String, required: true },
  amountPaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  createdAt: { type: Date, default: Date.now },
});

simulatedPayoutSchema.index({ instructorId: 1, requestId: 1 }, { unique: true });

export default mongoose.model<ISimulatedPayout>('SimulatedPayout', simulatedPayoutSchema);
