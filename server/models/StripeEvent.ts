import mongoose, { Schema } from 'mongoose';

/**
 * A Stripe event whose changes have been saved. It is written in the same transaction as those
 * changes, so an event is recorded exactly when it has taken effect.
 */
export interface IStripeEvent {
  /** Stripe's own event id. Being the primary key, it can be recorded only once. */
  _id: string;
  type: string;
  checkoutId: string;
  processedAt: Date;
}

const stripeEventSchema = new Schema<IStripeEvent>({
  _id: { type: String, required: true },
  type: { type: String, required: true },
  checkoutId: { type: String, required: true },
  processedAt: { type: Date, default: Date.now },
});

export default mongoose.model<IStripeEvent>('StripeEvent', stripeEventSchema);
