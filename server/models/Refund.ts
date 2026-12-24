import mongoose, { Schema } from 'mongoose';

/** A refund Stripe reported. The amounts taken from each order are stored on the orders. */
export interface IRefund {
  /** Stripe's own refund id. Being the primary key, a refund can be applied only once. */
  _id: string;
  paymentIntentId: string;
  amountPaise: number;
  /** `needs_review`: it is not clear which orders it belongs to, so nothing was deducted yet. */
  status: 'applied' | 'needs_review';
  createdAt: Date;
}

const refundSchema = new Schema<IRefund>({
  _id: { type: String, required: true },
  paymentIntentId: { type: String, required: true },
  amountPaise: { type: Number, required: true },
  status: { type: String, enum: ['applied', 'needs_review'], required: true },
  createdAt: { type: Date, required: true },
});

export default mongoose.model<IRefund>('Refund', refundSchema);
