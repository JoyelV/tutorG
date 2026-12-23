import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import CartModel from '../models/Cart';
import Course from '../models/Course';
import Instructor from '../models/Instructor';
import orderModel from '../models/Orders';
import { logger } from '../utils/logger';
import { testEnv } from './helpers/testEnv';
import {
  CHECKOUT_ID, COURSE_ID, STUDENT_ID, TUTOR_ID, checkoutCompleted, coursePurchase, instructorPayout, sign,
} from './helpers/stripeEvents';

const tutor = { _id: TUTOR_ID, currentBalance: 100, earnings: 0, totalWithdrawals: 0, transactions: [], save: vi.fn() };

const order = (_id: string, amount: number, courseId = COURSE_ID) =>
  ({ _id, studentId: STUDENT_ID, courseId, tutorId: TUTOR_ID, amount, status: 'pending' });
let orders: any[];

/** Replaces every database call the webhook can make, so a test can assert none happened. */
const mockDatabase = () => ({
  findCourse: vi.spyOn(Course, 'findById').mockResolvedValue({
    _id: COURSE_ID, title: 'Test course', courseFee: 500, instructorId: TUTOR_ID,
  } as any),
  enrol: vi.spyOn(Course, 'findByIdAndUpdate').mockResolvedValue({} as any),
  findOrders: vi.spyOn(orderModel, 'find').mockImplementation((async () => orders) as any),
  // Behaves like the database: only an order that is still pending is changed.
  claimOrder: vi.spyOn(orderModel, 'findOneAndUpdate').mockImplementation((async (filter: any, update: any) => {
    const order = orders.find((o) => o._id === filter._id && o.status === filter.status);
    return order ? Object.assign(order, update) : null;
  }) as any),
  releaseOrder: vi.spyOn(orderModel, 'updateOne').mockImplementation((async (filter: any, update: any) =>
    Object.assign(orders.find((o) => o._id === filter._id)!, update)) as any),
  updateOrders: vi.spyOn(orderModel, 'updateMany').mockResolvedValue({} as any),
  findTutor: vi.spyOn(Instructor, 'findById').mockResolvedValue(tutor as any),
  findTutorByEmail: vi.spyOn(Instructor, 'findOne').mockResolvedValue(tutor as any),
  clearCart: vi.spyOn(CartModel, 'findOneAndDelete').mockResolvedValue(null as any),
});

let db: ReturnType<typeof mockDatabase>;

const send = (body: string, signature?: string, contentType = 'application/json') => {
  const req = request(app).post('/stripe-webhook').set('Content-Type', contentType);
  if (signature) req.set('Stripe-Signature', signature);
  return req.send(body);
};

const expectNothingWritten = () => {
  for (const call of Object.values(db)) expect(call).not.toHaveBeenCalled();
  expect(tutor.save).not.toHaveBeenCalled();
};

beforeEach(() => {
  orders = [order('order-1', 500)];
  tutor.currentBalance = 100;
  tutor.save = vi.fn().mockResolvedValue(undefined);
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
    for (const call of [db.claimOrder, db.enrol, db.clearCart, tutor.save]) expect(call).not.toHaveBeenCalled();
    expect(tutor.currentBalance).toBe(100);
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
  ])('refuses %s', (_name, session) => refused(coursePurchase(session)));

  it('refuses a checkout with no saved order', () => { orders = []; return refused(coursePurchase()); });
  it('refuses a session without a checkout id, such as one opened by the old version', () =>
    refused(checkoutCompleted({ type: 'course_purchase', cartItems: JSON.stringify([{ courseId: COURSE_ID, studentId: STUDENT_ID }]) })));
});

describe('POST /stripe-webhook: valid signed events', () => {
  const deliver = async (event: object = coursePurchase()) => {
    const payload = JSON.stringify(event);
    return send(payload, sign(payload));
  };

  it('completes the pending order of the checkout', async () => {
    const res = await deliver();
    expect(res.status).toBe(200);
    expect(db.findOrders).toHaveBeenCalledWith({ checkoutId: CHECKOUT_ID });
    expect(orders[0]).toMatchObject({ status: 'completed', sessionId: 'cs_test_1', amount: 500 });
    expect(db.enrol).toHaveBeenCalledWith(COURSE_ID, { $addToSet: { students: STUDENT_ID } });
    expect(db.clearCart).toHaveBeenCalledWith({ user: STUDENT_ID, course: COURSE_ID });
    expect(tutor.currentBalance).toBe(200);
    expect(tutor.save).toHaveBeenCalledTimes(1);
  });

  it('keeps the price agreed at checkout when the course fee changes before payment', async () => {
    db.findCourse.mockResolvedValue({ _id: COURSE_ID, title: 'Test course', courseFee: 9000, instructorId: TUTOR_ID } as any);
    expect((await deliver()).status).toBe(200);
    expect(orders[0].amount).toBe(500);
    expect(tutor.currentBalance).toBe(200);
  });

  it('adds decimal amounts exactly and credits both courses of one instructor', async () => {
    orders = [order('order-1', 19.99), order('order-2', 0.1, '2'.repeat(24))];
    tutor.currentBalance = 0.1 + 0.2; // 0.30000000000000004, left by older sums
    expect((await deliver(coursePurchase({ amount_total: 2009 }))).status).toBe(200);
    expect(tutor.currentBalance).toBe(4.32); // 0.30 + 4.00 + 0.02
    expect(orders.map((o) => o.status)).toEqual(['completed', 'completed']);
  });

  it('completes a free order', async () => {
    orders = [order('order-1', 0)];
    expect((await deliver(coursePurchase({ amount_total: 0, payment_status: 'no_payment_required' }))).status).toBe(200);
    expect(orders[0].status).toBe('completed');
    expect(tutor.currentBalance).toBe(100);
  });

  it('does not credit the instructor again when Stripe repeats the event', async () => {
    await deliver();
    expect((await deliver()).status).toBe(200);
    expect(tutor.currentBalance).toBe(200);
  });

  it('lets a failed delivery be retried', async () => {
    db.enrol.mockRejectedValueOnce(new Error('database down'));
    expect((await deliver()).status).toBe(500);
    expect(orders[0].status).toBe('pending');
    expect(tutor.currentBalance).toBe(100);
    expect((await deliver()).status).toBe(200);
    expect(tutor.currentBalance).toBe(200);
  });

  it('marks unpaid orders expired when Stripe closes the session', async () => {
    expect((await deliver({ ...coursePurchase(), type: 'checkout.session.expired' })).status).toBe(200);
    expect(db.updateOrders).toHaveBeenCalledWith({ checkoutId: CHECKOUT_ID, status: 'pending' }, { status: 'expired' });
    expect(db.claimOrder).not.toHaveBeenCalled();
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
    expect(tutor.currentBalance).toBe(100);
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
