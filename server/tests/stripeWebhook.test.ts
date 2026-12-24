import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import CartModel from '../models/Cart';
import Course from '../models/Course';
import Instructor from '../models/Instructor';
import orderModel from '../models/Orders';
import StripeEvent from '../models/StripeEvent';
import { logger } from '../utils/logger';
import { query } from './helpers/accounts';
import { testEnv } from './helpers/testEnv';
import {
  CHECKOUT_ID, COURSE_ID, STUDENT_ID, TUTOR_ID, checkoutCompleted, coursePurchase, instructorPayout, sign,
} from './helpers/stripeEvents';

vi.mock('../utils/transaction', () => ({ inTransaction: (work: any) => work(null) }));

const order = { _id: 'order-1', studentId: STUDENT_ID, courseId: COURSE_ID, tutorId: TUTOR_ID, amount: 500, status: 'pending' };
let orders: any[];

/**
 * Replaces every database call the webhook can make, so a test can assert none happened.
 * What a valid payment changes is tested in tests/integration, against a real database.
 */
const mockDatabase = () => ({
  findEvent: vi.spyOn(StripeEvent, 'exists').mockReturnValue(query(null)),
  recordEvent: vi.spyOn(StripeEvent, 'create').mockResolvedValue([] as any),
  findOrders: vi.spyOn(orderModel, 'find').mockImplementation(() => query(orders)),
  findOwned: vi.spyOn(orderModel, 'exists').mockReturnValue(query(null)),
  updateOrder: vi.spyOn(orderModel, 'updateOne').mockReturnValue(query({ matchedCount: 1 })),
  updateOrders: vi.spyOn(orderModel, 'updateMany').mockReturnValue(query({ matchedCount: 1 })),
  enrol: vi.spyOn(Course, 'findByIdAndUpdate').mockReturnValue(query({ title: 'Test course' })),
  credit: vi.spyOn(Instructor, 'updateOne').mockReturnValue(query({ matchedCount: 1 })),
  findTutorByEmail: vi.spyOn(Instructor, 'findOne').mockReturnValue(query(null)),
  clearCart: vi.spyOn(CartModel, 'deleteOne').mockReturnValue(query({})),
});

let db: ReturnType<typeof mockDatabase>;

const send = (body: string, signature?: string, contentType = 'application/json') => {
  const req = request(app).post('/stripe-webhook').set('Content-Type', contentType);
  if (signature) req.set('Stripe-Signature', signature);
  return req.send(body);
};

const expectNothingWritten = () => {
  for (const call of Object.values(db)) expect(call).not.toHaveBeenCalled();
};

beforeEach(() => {
  orders = [order];
  db = mockDatabase();
});

afterEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = testEnv.STRIPE_WEBHOOK_SECRET;
});

describe('POST /stripe-webhook: rejected requests', () => {
  const payload = JSON.stringify(coursePurchase());

  it('rejects a request with no signature', async () => {
    const res = await send(payload);
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects a junk signature', async () => {
    const res = await send(payload, 'junk');
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects a signature made with a different secret', async () => {
    const res = await send(payload, sign(payload, { secret: 'whsec_attacker' }));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects a payload changed after signing', async () => {
    const tampered = payload.replace('50000', '1');
    expect(tampered).not.toBe(payload);
    const res = await send(tampered, sign(payload));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects the same JSON with different bytes', async () => {
    const res = await send(JSON.stringify(JSON.parse(payload), null, 2), sign(payload));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects a correctly signed but old request', async () => {
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
    const res = await send(payload, sign(payload, { timestamp: tenMinutesAgo }));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('rejects a content type that is not JSON', async () => {
    const res = await send(payload, sign(payload), 'text/plain');
    expect(res.status).toBe(400);
    expectNothingWritten();
  });

  it('does not reveal why verification failed', async () => {
    const res = await send(payload, 'junk');
    expect(res.body.message).toBe('Invalid webhook request');
  });

  it.each([undefined, ''])('fails closed when the secret is %j at runtime', async (secret) => {
    const signature = sign(payload);
    if (secret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = secret;
    const res = await send(payload, signature);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('STRIPE_WEBHOOK_SECRET');
    expectNothingWritten();
  });
});

describe('POST /stripe-webhook: signed but malformed events', () => {
  it.each([
    ['invalid JSON', '{"id":'],
    ['an empty object', '{}'],
    ['JSON null', 'null'],
    ['no data', JSON.stringify({ id: 'evt', type: 'checkout.session.completed' })],
    ['no data.object', JSON.stringify({ id: 'evt', type: 'checkout.session.completed', data: {} })],
  ])('rejects %s', async (_name, payload) => {
    const res = await send(payload, sign(payload));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });
});

describe('POST /stripe-webhook: payments that do not match a pending order', () => {
  const expectNothingFulfilled = () => {
    for (const call of [db.recordEvent, db.updateOrder, db.enrol, db.clearCart, db.credit]) expect(call).not.toHaveBeenCalled();
  };
  const refused = async (event: object) => {
    const payload = JSON.stringify(event);
    expect((await send(payload, sign(payload))).status).toBe(400);
    expectNothingFulfilled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('cs_test_1'));
  };

  it.each([
    ['an amount lower than the order', { amount_total: 100 }],
    ['an amount one paise lower', { amount_total: 49999 }],
    ['an amount higher than the order', { amount_total: 50001 }],
    ['no amount', { amount_total: null }],
    ['another currency', { currency: 'usd' }],
    ['no payment', { payment_status: 'unpaid' }],
    ['an amount said to need no payment', { payment_status: 'no_payment_required' }],
  ])('refuses %s', (_name, session) => refused(coursePurchase(session)));

  it('refuses a checkout with no saved order', () => { orders = []; return refused(coursePurchase()); });
  it('refuses another session than the one opened for the checkout', () => {
    orders = [{ ...order, sessionId: 'cs_original' }];
    return refused(coursePurchase());
  });
  it('refuses a session without a checkout id, such as one opened by the old version', () =>
    refused(checkoutCompleted({ type: 'course_purchase', cartItems: JSON.stringify([{ courseId: COURSE_ID, studentId: STUDENT_ID }]) })));
});

describe('POST /stripe-webhook: valid signed events', () => {
  const deliver = async (event: object = coursePurchase()) => {
    const payload = JSON.stringify(event);
    return send(payload, sign(payload));
  };

  it('fulfils the orders of the checkout and records the event', async () => {
    expect((await deliver()).status).toBe(200);
    expect(db.findOrders).toHaveBeenCalledWith({ checkoutId: CHECKOUT_ID });
    for (const call of [db.recordEvent, db.updateOrder, db.enrol, db.clearCart, db.credit]) expect(call).toHaveBeenCalledTimes(1);
  });

  it('marks unpaid orders expired when Stripe closes the session', async () => {
    expect((await deliver({ ...coursePurchase(), type: 'checkout.session.expired' })).status).toBe(200);
    expect(db.updateOrders).toHaveBeenCalledWith({ checkoutId: CHECKOUT_ID, status: 'pending' }, { status: 'expired', holdsCourse: false });
    expect(db.updateOrder).not.toHaveBeenCalled();
  });

  it('accepts a JSON content type with a charset', async () => {
    const payload = JSON.stringify(coursePurchase());
    const res = await send(payload, sign(payload), 'application/json; charset=utf-8');
    expect(res.status).toBe(200);
  });

  it('acknowledges event types it does not handle', async () => {
    const payload = JSON.stringify({ ...coursePurchase(), type: 'customer.created' });
    const res = await send(payload, sign(payload));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });
    expectNothingWritten();
  });

  it('acknowledges a checkout from an unknown flow', async () => {
    const payload = JSON.stringify(checkoutCompleted({ type: 'something_else' }));
    const res = await send(payload, sign(payload));
    expect(res.status).toBe(200);
    expectNothingWritten();
  });

  it('is not subject to the general rate limiter', async () => {
    const payload = JSON.stringify(checkoutCompleted({ type: 'something_else' }));
    const res = await send(payload, sign(payload));
    expect(res.headers).not.toHaveProperty('ratelimit-limit');
  });
});

describe('payouts are disabled', () => {
  it.each(['500', '-100000000'])('a signed payout event of %s changes no balance', async (amount) => {
    const payload = JSON.stringify(instructorPayout(amount));
    const res = await send(payload, sign(payload));

    expect(res.status).toBe(200); // acknowledged, so Stripe does not retry for days
    expectNothingWritten();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('cs_test_1'));
  });
});

describe('other routes', () => {
  it('still parse JSON bodies', async () => {
    const res = await request(app).post('/api/user/login').send({ email: 'not-an-email', password: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Invalid email address');
  });
});
