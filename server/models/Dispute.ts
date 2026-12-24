import mongoose, { Schema } from 'mongoose';

/**
 * A Stripe chargeback (dispute). One dispute moves through states over several webhook events
 * (created -> updated -> closed); `status` is the furthest lifecycle state we have applied, so a
 * repeated or out-of-order delivery is recognised and never applied twice.
 *
 *   open         the charge is being disputed; the instructor's share is reserved, not lost
 *   lost         the dispute was decided against us; the share is a permanent loss, access revoked
 *   won          the dispute was decided in our favour; the reservation is released, access restored
 *   needs_review the disputed amount could not be matched to one set of orders; nothing was changed
 *
 * The per-order effect (which orders, how much) lives on the orders' `disputes[]`, exactly as a
 * refund's effect lives on `refunds[]`. This document is the idempotency key and the audit record.
 */
export interface IDispute {
  /** Stripe's own dispute id (dp_...). Being the primary key, it is recorded once. */
  _id: string;
  paymentIntentId: string;
  amountPaise: number;
  reason?: string;
  status: 'open' | 'won' | 'lost' | 'needs_review';
  /** Stripe's own status at the last event we applied, kept for the audit trail. */
  stripeStatus: string;
  /** Which orders the disputed amount was charged to, and how much of each. */
  allocations: { orderId: string; amountPaise: number }[];
  /** The instructor share actually reversed when the dispute was lost (0 while open or won). */
  reversedSharePaise: number;
  /** Every Stripe status this dispute has reported, in order, for the audit trail. */
  history: { stripeStatus: string; at: Date }[];
  createdAt: Date;
  updatedAt: Date;
}

const disputeSchema = new Schema<IDispute>({
  _id: { type: String, required: true },
  paymentIntentId: { type: String, required: true },
  amountPaise: { type: Number, required: true, validate: Number.isInteger },
  reason: { type: String },
  status: { type: String, enum: ['open', 'won', 'lost', 'needs_review'], required: true },
  stripeStatus: { type: String, required: true },
  allocations: {
    type: [{ _id: false, orderId: String, amountPaise: Number }],
    default: [],
  },
  reversedSharePaise: { type: Number, default: 0, validate: Number.isInteger },
  history: {
    type: [{ _id: false, stripeStatus: String, at: Date }],
    default: [],
  },
}, { timestamps: true });

disputeSchema.index({ paymentIntentId: 1 });

export default mongoose.model<IDispute>('Dispute', disputeSchema);
