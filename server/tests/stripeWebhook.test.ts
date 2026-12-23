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
  COURSE_ID, STUDENT_ID, TUTOR_ID, checkoutCompleted, coursePurchase, instructorPayout, sign,
} from './helpers/stripeEvents';

const tutor = { _id: TUTOR_ID, currentBalance: 100, earnings: 0, totalWithdrawals: 0, transactions: [], save: vi.fn() };

/** Replaces every database call the webhook can make, so a test can assert none happened. */
const mockDatabase = () => ({
  findCourse: vi.spyOn(Course, 'findById').mockResolvedValue({
    _id: COURSE_ID, title: 'Test course', courseFee: 500, instructorId: TUTOR_ID,
  } as any),
  enrol: vi.spyOn(Course, 'findByIdAndUpdate').mockResolvedValue({} as any),
  createOrder: vi.spyOn(orderModel, 'create').mockResolvedValue({ _id: 'order' } as any),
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
    const tampered = payload.replace(STUDENT_ID, 'c'.repeat(24));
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

  it.each([
    ['missing', undefined],
    ['not JSON', '[oops'],
    ['an empty list', '[]'],
    ['not a list', '{}'],
    ['an invalid id', JSON.stringify([{ courseId: 'nope', studentId: STUDENT_ID }])],
    ['an operator instead of an id', JSON.stringify([{ courseId: { $ne: null }, studentId: STUDENT_ID }])],
    ['one bad item among good ones', JSON.stringify([{ courseId: COURSE_ID, studentId: STUDENT_ID }, {}])],
  ])('rejects a purchase whose cartItems is %s', async (_name, cartItems) => {
    const payload = JSON.stringify(
      checkoutCompleted({ type: 'course_purchase', ...(cartItems === undefined ? {} : { cartItems }) }),
    );
    const res = await send(payload, sign(payload));
    expect(res.status).toBe(400);
    expectNothingWritten();
  });
});

describe('POST /stripe-webhook: valid signed events', () => {
  it('fulfils a course purchase as before', async () => {
    const payload = JSON.stringify(coursePurchase());
    const res = await send(payload, sign(payload));

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('success');
    expect(db.createOrder).toHaveBeenCalledTimes(1);
    expect(db.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      studentId: STUDENT_ID, courseId: COURSE_ID, tutorId: TUTOR_ID, amount: 500, sessionId: 'cs_test_1',
    }));
    expect(db.enrol).toHaveBeenCalledWith(COURSE_ID, { $push: { students: STUDENT_ID } });
    expect(tutor.currentBalance).toBe(200);
    expect(tutor.save).toHaveBeenCalledTimes(1);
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
