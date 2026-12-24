import { Request, Response } from "express";
import Stripe from "stripe";
import { stripe } from "../config/stripe";
import { startCheckout } from "../services/checkoutService";
import { completeCheckout, expireCheckout } from "../services/fulfilmentService";
import { recordRefund } from "../services/refundService";
import { recordDispute } from "../services/disputeService";
import { logger } from '../utils/logger';
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";
import { ApiResponse } from "../utils/ApiResponse";
import { AuthenticatedRequest } from "../utils/VerifyToken";
import { stripeEventSchema } from "../validations/webhookSchema";

export const stripePayment = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const cartItems: { courseId: string }[] = req.body.cartItems;
  const url = await startCheckout(req.userId!, cartItems.map((item) => item.courseId));
  res.status(200).json(new ApiResponse(200, { url }, "Stripe session created successfully"));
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

export const handleStripeWebhook = asyncHandler(async (req: Request, res: Response) => {
  const event = verifyStripeEvent(req);

  if (event.type === "checkout.session.expired") {
    await expireCheckout(event.data.object);
  } else if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed") {
    await recordRefund(event.data.object);
  } else if (event.type === "charge.dispute.created" || event.type === "charge.dispute.updated" || event.type === "charge.dispute.closed") {
    await recordDispute(event, event.data.object);
  } else if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const flowType = session.metadata?.type;

    if (flowType === 'instructor_payout') {
      // Payouts are disabled. A session opened before that could still complete, so it is
      // acknowledged (a retry would not help) and logged for a manual refund.
      logger.error(`Payouts are disabled: ignored completed payout session ${session.id}`);
    } else if (flowType === 'course_purchase') {
      await completeCheckout(event, session);
    } else {
      logger.warn(`Unknown flow type: ${flowType}`);
    }
  }
  res.status(200).json({ received: true });
});
