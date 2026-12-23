import { Request, Response, NextFunction } from "express";
import Course from "../models/Course";
import Stripe from "stripe";
import orderModel from "../models/Orders";
import CartModel from "../models/Cart";
import { OrderController } from './orderController';
import { logger } from '../utils/logger';
import Instructor from "../models/Instructor";
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";
import { ApiResponse } from "../utils/ApiResponse";
import { AuthenticatedRequest } from "../utils/VerifyToken";
import { socketService } from "../utils/socketService";
import { purchasedItemsSchema, stripeEventSchema } from "../validations/webhookSchema";

const stripeSecretKey = process.env.STRIPE_SECRET_KEY as string;

if (!stripeSecretKey) {
  throw new Error("Stripe secret key not provided");
}

const stripe = new Stripe(stripeSecretKey, {
  apiVersion: "2024-11-20.acacia",
});

export const stripePayment = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { cartItems } = req.body;

  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    throw new AppError(400, "Cart items are required");
  }

  const lineItems = cartItems.map((item: any) => {
    const { courseId, courseFee, title, thumbnail } = item;

    return {
      price_data: {
        currency: "INR",
        product_data: {
          name: title,
          images: thumbnail ? [thumbnail] : [],
          metadata: {
            courseId,
          },
        },
        unit_amount: courseFee * 100,
      },
      quantity: 1,
    };
  });

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card"],
    line_items: lineItems,
    mode: "payment",
    billing_address_collection: 'auto',
    success_url: `${process.env.CLIENT_URL}/paymentSuccess?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.CLIENT_URL}/cart`,
    metadata: {
      type: 'course_purchase',
      cartItems: JSON.stringify(
        cartItems.map(({ courseId }) => ({
          courseId,
          studentId: req.userId,
        })),
      )
    }
  });

  res.status(200).json(new ApiResponse(200, { url: session.url }, "Stripe session created successfully"));
});

/**
 * Verifies that a webhook request really came from Stripe and returns its event.
 *
 * `req.body` must still be the raw bytes Stripe sent, because the signature covers
 * those exact bytes. There is no unverified fallback: without a secret, every
 * request is refused. The caller is told nothing about why; the reason is logged.
 */
const verifyStripeEvent = (req: Request): Stripe.Event => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    logger.error("Stripe webhook refused: STRIPE_WEBHOOK_SECRET is not set");
    throw new AppError(500, "Webhook processing is unavailable");
  }

  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string" || !Buffer.isBuffer(req.body)) {
    logger.warn("Stripe webhook rejected: missing signature or non-JSON content type");
    throw new AppError(400, "Invalid webhook request");
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, secret);
  } catch (err) {
    logger.warn(`Stripe webhook rejected: ${err instanceof Error ? err.constructor.name : "unknown error"}`);
    throw new AppError(400, "Invalid webhook request");
  }

  if (!stripeEventSchema.safeParse(event).success) {
    logger.warn("Stripe webhook rejected: signed payload is not a Stripe event");
    throw new AppError(400, "Invalid webhook request");
  }
  return event;
};

/** Checks every item before anything is written, so a bad one cannot cause a partial order. */
const parsePurchasedItems = (session: Stripe.Checkout.Session) => {
  try {
    return purchasedItemsSchema.parse(JSON.parse(session.metadata?.cartItems ?? ""));
  } catch {
    logger.error(`Stripe webhook rejected: invalid cartItems metadata on session ${session.id}`);
    throw new AppError(400, "Invalid webhook request");
  }
};

export const handleStripeWebhook = asyncHandler(async (req: Request, res: Response) => {
  const event = verifyStripeEvent(req);

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const flowType = session.metadata?.type;

    if (flowType === 'instructor_payout') {
      // Payouts are disabled. A session opened before that could still complete, so it is
      // acknowledged (a retry would not help) and logged for a manual refund.
      logger.error(`Payouts are disabled: ignored completed payout session ${session.id}`);
    } else if (flowType === 'course_purchase') {
      const cartItems = parsePurchasedItems(session);
      const sessionId = session.id;

      const orderPromises = cartItems.map(async (item) => {
        const { courseId, studentId } = item;

        const courseData = await Course.findById(courseId);
        if (!courseData) {
          throw new AppError(404, 'Course not found in purchase flow');
        }

        const order = await orderModel.create({
          studentId,
          courseId: courseData._id,
          tutorId: courseData.instructorId,
          amount: courseData.courseFee,
          paymentMethod: 'Stripe',
          sessionId,
        });

        await Course.findByIdAndUpdate(courseData._id, {
          $push: { students: studentId },
        });

        const instructor = await Instructor.findById(courseData.instructorId);
        if (!instructor) throw new AppError(404, 'Instructor not found for earnings update');

        const earnings = courseData.courseFee * 0.2;
        instructor.currentBalance = (instructor.currentBalance as number) + earnings;
        await instructor.save();

        if (order) {
          // Real-time notification for instructor
          socketService.emitNotification(courseData.instructorId.toString(), {
            title: 'New Student Enrollment!',
            message: `A new student has enrolled in your course "${courseData.title}".`,
            type: 'info'
          });

          const deletedCart = await CartModel.findOneAndDelete({ user: studentId });
          if (deletedCart) {
            logger.info(`Cart cleared for user: ${studentId}`);
          } else {
            logger.warn("No cart found for user:", studentId);
          }
        }
        return order;
      });

      const orders = await Promise.all(orderPromises);
      res.status(200).json({ status: 'success', orders });
      return;
    } else {
      logger.warn(`Unknown flow type: ${flowType}`);
    }
  }
  res.status(200).json({ received: true });
});
