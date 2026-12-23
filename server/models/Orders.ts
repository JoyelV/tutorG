import mongoose, { Schema, Document, Model, model } from 'mongoose';

/** States of an order that has not been paid for. */
const UNPAID = ['pending', 'failed', 'expired'];

/**
 * Add this to every query that treats an order as a purchase: an order now exists before it is
 * paid. It lists the unpaid states because older paid orders say `success`, or have no status.
 */
export const PAID = { status: { $nin: UNPAID } };

export interface ORDER extends Document {
  studentId: mongoose.Schema.Types.ObjectId;
  courseId: mongoose.Schema.Types.ObjectId;
  tutorId: mongoose.Schema.Types.ObjectId;
  status: string;
  paymentMethod: string;
  /** Shared by the orders of one payment. */
  checkoutId?: string;
  sessionId?: string;
  amount: number;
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
    enum: [...UNPAID, 'completed', 'success'],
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

const orderModel: Model<ORDER> = mongoose.model<ORDER>('Orders', orderSchema);

export default orderModel;