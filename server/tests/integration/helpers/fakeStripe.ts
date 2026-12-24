import { randomUUID } from 'crypto';
import Stripe from 'stripe';
import { vi } from 'vitest';
import { testEnv } from '../../helpers/testEnv';
import { deliver as send } from './delivery';

const api = Object.getPrototypeOf(new Stripe(testEnv.STRIPE_SECRET_KEY).checkout.sessions);

/**
 * Stripe Checkout in memory. It keeps the one rule the application relies on: a session is open,
 * complete or expired, and only an open one can be paid or expired.
 */
export const fakeStripe = () => {
  const sessions = new Map<string, any>();
  const mustBeOpen = (id: string) => {
    const session = sessions.get(id);
    if (session?.status !== 'open') throw new Error(`Only open sessions can change: ${id} is ${session?.status}`);
    return session;
  };

  const create = vi.spyOn(api, 'create').mockImplementation((async (params: any) => {
    await new Promise((resolve) => setTimeout(resolve, 20)); // a network call: lets requests overlap
    const id = `cs_${randomUUID()}`;
    const amount_total = params.line_items.reduce((sum: number, line: any) => sum + line.price_data.unit_amount, 0);
    const session = {
      id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', payment_intent: null,
      currency: 'inr', amount_total, metadata: params.metadata, url: `https://stripe.test/${id}`,
    };
    sessions.set(id, session);
    return { ...session };
  }) as any);
  const expire = vi.spyOn(api, 'expire').mockImplementation((async (id: string) => {
    mustBeOpen(id).status = 'expired';
  }) as any);
  vi.spyOn(api, 'retrieve').mockImplementation((async (id: string) => ({ ...sessions.get(id) })) as any);

  vi.spyOn(api, 'list').mockImplementation((async ({ payment_intent }: any) => ({
    data: [...sessions.values()].filter((session) => session.payment_intent === payment_intent),
  })) as any);

  return {
    sessions, create, expire,
    open: () => [...sessions.values()].filter((session) => session.status === 'open'),
    /** The student pays on Stripe's page. Returns the event Stripe then sends. */
    pay: (url: string) => {
      const session = mustBeOpen(url.split('/').pop()!);
      Object.assign(session, session.amount_total
        ? { status: 'complete', payment_status: 'paid', payment_intent: `pi_${randomUUID()}` }
        : { status: 'complete', payment_status: 'no_payment_required' });
      return event(session);
    },
  };
};

export const event = (session: any, type = 'checkout.session.completed') =>
  ({ id: `evt_${randomUUID()}`, object: 'event', type, data: { object: { ...session } } });

/** What Stripe sends when a payment, or part of it, is refunded. */
export const refundEvent = (paymentIntent: string, amount: number, refund: object = {}, type = 'refund.created') =>
  event({ id: `re_${randomUUID()}`, object: 'refund', amount, payment_intent: paymentIntent, status: 'succeeded', metadata: {}, created: Math.ceil(Date.now() / 1000), ...refund }, type);

type DisputeStatus = 'warning_needs_response' | 'needs_response' | 'under_review' | 'won' | 'lost' | 'warning_closed';

/**
 * What Stripe sends for a chargeback. Pass the same `id` across calls to move one dispute through
 * its lifecycle (created -> closed). `status` drives whether it opens, is won or is lost.
 */
export const disputeEvent = (
  paymentIntent: string,
  amount: number,
  status: DisputeStatus,
  { id, type, charge, reason }: { id?: string; type?: string; charge?: string; reason?: string } = {},
) => {
  const closed = status === 'won' || status === 'lost' || status === 'warning_closed';
  return event({
    id: id ?? `dp_${randomUUID()}`, object: 'dispute', payment_intent: paymentIntent, charge: charge ?? `ch_${randomUUID()}`,
    amount, currency: 'inr', status, reason: reason ?? 'fraudulent', created: Math.ceil(Date.now() / 1000),
  }, type ?? (closed ? 'charge.dispute.closed' : 'charge.dispute.created'));
};

/** Delivers an event as Stripe does: signed, over HTTP. */
export const deliver = (body: object) => send(JSON.stringify(body));
