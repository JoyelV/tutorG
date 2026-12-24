import mongoose, { Schema, Document, Model, model } from 'mongoose';

/** States of an order that has not been paid for. */
export const UNPAID = ['pending', 'failed', 'expired'];

/** Paid, but the student already owned the course. It must be refunded, and is not a purchase. */
export const DUPLICATE = 'duplicate';

/** Paid, and returned in full. The student no longer has the course. */
export const REFUNDED = 'refunded';

/**
 * Add this to every query that treats an order as a purchase: an order now exists before it is
 * paid. It lists the other states because older paid orders say `success`, or have no status.
 */
export const PAID = { status: { $nin: [...UNPAID, DUPLICATE, REFUNDED] } };

/** Every purchase that ever earned something, including those refunded or charged back since. */
export const SOLD = { status: { $nin: [...UNPAID, DUPLICATE] } };

/**
 * Add to a PAID access check to also exclude an order whose course is held back by a chargeback:
 * `open` suspends access while the dispute runs, `lost` revokes it. A `won` entry does not block.
 */
export const NOT_DISPUTED = { disputes: { $not: { $elemMatch: { status: { $in: ['open', 'lost'] } } } } };

export interface ORDER extends Document {
  studentId: mongoose.Schema.Types.ObjectId;
  courseId: mongoose.Schema.Types.ObjectId;
  tutorId: mongoose.Schema.Types.ObjectId;
  status: string;
  paymentMethod: string;
  /** Shared by the orders of one payment. */
  checkoutId?: string;
  sessionId?: string;
  /** Stripe's reference of the payment. Free orders have none. */
  paymentIntentId?: string;
  /** True while the order is open or completed: no other order may then sell this course to this student. */
  holdsCourse?: boolean;
  amount: number;
  /** The instructor's part of `amount`, as agreed when it was paid. Older orders lack it. */
  instructorSharePaise?: number;
  refunds?: { refundId: string; amountPaise: number; date: Date }[];
  /**
   * Chargebacks that touched this order. `open` reserves the share (not withdrawable, not yet
   * lost); `lost` is a permanent loss, like a refund; `won` released the reservation. Access is
   * suspended while any entry is `open` and revoked once one is `lost`.
   */
  disputes?: { disputeId: string; amountPaise: number; status: 'open' | 'lost' | 'won'; date: Date }[];
  metadata: any;
  createdAt: Date;
  updatedAt: Date;
}

const orderSchema = new Schema<ORDER>({
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: 'User',
  },
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: 'Course',
  },
  tutorId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: 'Instructor',
  },
  amount: {
    type: Number,
    required: true,
  },
  status: {
    type: String,
    enum: [...UNPAID, 'completed', 'success', DUPLICATE, REFUNDED],
    default: 'pending',
  },
  paymentMethod: {
    type: String,
    enum: ['Stripe', 'Wallet'],
    required: true,
  },
  checkoutId: { type: String },
  // Unknown until Stripe has opened the payment page.
  sessionId: { type: String },
  paymentIntentId: { type: String },
  holdsCourse: { type: Boolean },
  instructorSharePaise: { type: Number, validate: Number.isInteger },
  refunds: {
    type: [{ _id: false, refundId: String, amountPaise: Number, date: Date }],
    default: undefined,
  },
  disputes: {
    type: [{ _id: false, disputeId: String, amountPaise: Number, status: { type: String, enum: ['open', 'lost', 'won'] }, date: Date }],
    default: undefined,
  },
  metadata: {
    type: Schema.Types.Mixed,
    required: false,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
}, { timestamps: true });

// Performance Indexes
orderSchema.index({ studentId: 1 });
orderSchema.index({ courseId: 1 });
orderSchema.index({ tutorId: 1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ checkoutId: 1 });
orderSchema.index({ sessionId: 1 });

// The database, not the code, has the last word when two requests arrive together. The filters
// leave out older orders, which lack these fields and may contain duplicates.
orderSchema.index({ studentId: 1, courseId: 1 }, { unique: true, partialFilterExpression: { holdsCourse: true } });
orderSchema.index({ checkoutId: 1, courseId: 1 }, { unique: true, partialFilterExpression: { checkoutId: { $exists: true } } });
orderSchema.index({ paymentIntentId: 1, courseId: 1 }, { unique: true, partialFilterExpression: { paymentIntentId: { $exists: true } } });

const orderModel: Model<ORDER> = mongoose.model<ORDER>('Orders', orderSchema);

export default orderModel;