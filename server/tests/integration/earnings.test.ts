import { randomUUID } from 'crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Instructor from '../../models/Instructor';
import { logger } from '../../utils/logger';
import {
  asTutor, balanceOf, connect, disconnect, insertOrder, newCourse, newStudent, newTutor, ordersOf, studentsOf,
} from './helpers/database';
import { deliver, event, fakeStripe, refundEvent } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

let stripe: ReturnType<typeof fakeStripe>;
let tutor: string;

beforeAll(connect);
afterAll(disconnect);
beforeEach(async () => { stripe = fakeStripe(); tutor = await newTutor(); });

type Student = Awaited<ReturnType<typeof newStudent>>;
/** A purchase through the real checkout and webhook. Returns the payment and its orders. */
const buy = async (courses: string[], student?: Student) => {
  const buyer = student ?? await newStudent();
  const res = await request(app).post('/api/user/stripepayment').set(buyer.auth).send({ cartItems: courses.map((courseId) => ({ courseId })) });
  expect(res.status).toBe(200);
  const paid = stripe.pay(res.body.data.url);
  expect((await deliver(paid)).status).toBe(200);
  return { student: buyer, paid, payment: paid.data.object.payment_intent as string };
};
const earnings = async (id = tutor) => {
  const res = await request(app).get('/api/instructor/earnings/details').set(asTutor(id));
  expect(res.status).toBe(200);
  return res.body.data;
};
const history = async (id = tutor, query = '') =>
  (await request(app).get(`/api/instructor/earnings/history${query}`).set(asTutor(id))).body.data;
const payout = (amount: unknown, requestId: string = randomUUID(), id = tutor) =>
  request(app).post('/api/instructor/payouts/simulated').set(asTutor(id)).send({ amount, requestId });
/** The stored balance is a second, independent record of the same money. */
const expectReconciled = async (id = tutor) =>
  expect(Math.round((await balanceOf(id)) * 100)).toBe((await earnings(id)).availableBalancePaise);

describe('earnings', () => {
  it('come from the amounts students paid, not from the current fee', async () => {
    const [a, b] = [await newCourse(tutor, 499.99), await newCourse(tutor, 1000)];
    await buy([a]); await buy([a]); await buy([a, b]);
    await mongoose.model('Course').updateMany({ instructorId: tutor }, { courseFee: 9999 });

    // Shares are rounded per sale: 3 x 100.00 (20% of 499.99 is 99.998) + 200.00
    expect(await earnings()).toMatchObject({
      currency: 'inr', sharePercent: 20, grossSalesPaise: 249997, grossEarningsPaise: 50000, refundsPaise: 0,
      netEarningsPaise: 50000, simulatedPayoutsPaise: 0, availableBalancePaise: 50000, actualPayoutsSupported: false,
    });
    const total = await request(app).get('/api/instructor/stats/earnings-total').set(asTutor(tutor));
    expect(total.body.data).toEqual({ totalEarnings: 500 });
    await expectReconciled();
  });

  it('are whole paise in every field and add up without drift', async () => {
    const course = await newCourse(tutor, 0.55);
    for (let i = 0; i < 7; i++) await buy([course]);
    const summary = await earnings();
    for (const [key, value] of Object.entries(summary)) if (key.endsWith('Paise')) expect(Number.isInteger(value)).toBe(true);
    expect(summary.netEarningsPaise).toBe(77);
    await expectReconciled();
  });

  it('ignore pending, failed and expired orders, and enrolled students without an order', async () => {
    const course = await newCourse(tutor);
    for (const status of ['pending', 'failed', 'expired']) {
      await insertOrder({ studentId: (await newStudent())._id, courseId: course, tutorId: tutor, amount: 500, status });
    }
    await mongoose.model('Course').updateOne({ _id: course }, { students: [(await newStudent())._id] });
    expect(await earnings()).toMatchObject({ grossSalesPaise: 0, availableBalancePaise: 0 });
    expect((await history()).total).toBe(0);
  });

  it('are not doubled by repeated or simultaneous webhooks', async () => {
    const { paid } = await buy([await newCourse(tutor)]);
    await Promise.all([paid, paid, event(paid.data.object), event(paid.data.object)].map(deliver));
    expect((await earnings()).netEarningsPaise).toBe(10000);
    expect((await history()).total).toBe(1);
    await expectReconciled();
  });

  it('are private to each instructor, and name no students', async () => {
    const other = await newTutor();
    const { student } = await buy([await newCourse(tutor), await newCourse(other, 300)]);
    expect((await earnings()).netEarningsPaise).toBe(10000);
    expect((await earnings(other)).netEarningsPaise).toBe(6000);
    // Naming another instructor in the request changes nothing.
    const res = await request(app).get(`/api/instructor/earnings/details?instructorId=${other}&userId=${other}`).set(asTutor(tutor));
    expect(res.body.data.netEarningsPaise).toBe(10000);
    expect(JSON.stringify(await history())).not.toContain(student._id);
    expect((await history()).total).toBe(1);
    for (const path of ['earnings/details', 'earnings/history', 'stats/earnings-total']) {
      expect((await request(app).get(`/api/instructor/${path}`)).status).toBe(401);
      expect((await request(app).get(`/api/instructor/${path}`).set(student.auth)).status).toBe(403);
    }
  });

  it('history is newest first and comes in pages', async () => {
    const course = await newCourse(tutor);
    for (let i = 0; i < 12; i++) await buy([course]);
    const [first, second] = [await history(), await history(tutor, '?page=2')];
    expect([first.entries.length, second.entries.length, first.total, first.pages]).toEqual([10, 2, 12, 2]);
    expect(first.entries[0]).toMatchObject({ type: 'sale', orderPaise: 50000, amountPaise: 10000, courseTitle: `Course ${course}` });
    const dates = [...first.entries, ...second.entries].map((e: any) => e.date);
    expect(dates).toEqual([...dates].sort().reverse());
    for (const page of ['0', '-1', 'x', '1.5', '99999999999999999999']) expect((await history(tutor, `?page=${page}`)).page).toBe(1);
  });
});

describe('refunds', () => {
  it('a full refund deducts the share, removes access and allows buying again', async () => {
    const course = await newCourse(tutor);
    const { student, payment } = await buy([course]);
    expect((await deliver(refundEvent(payment, 50000))).status).toBe(200);
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 10000, refundsPaise: 10000, netEarningsPaise: 0, availableBalancePaise: 0 });
    expect((await ordersOf(student._id))[0].status).toBe('refunded');
    expect(await studentsOf(course)).toEqual([]);
    expect((await history()).entries.map((e: any) => [e.type, e.amountPaise])).toEqual([['refund', -10000], ['sale', 10000]]);
    await expectReconciled();

    await buy([course], student);
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 20000, refundsPaise: 10000, netEarningsPaise: 10000 });
    await expectReconciled();
  });

  it('partial refunds deduct in proportion, keep access, and end at exactly zero', async () => {
    const course = await newCourse(tutor, 0.99); // share: 20 paise
    const { student, payment } = await buy([course]);
    for (const [amount, net] of [[33, 13], [33, 7], [33, 0]]) {
      expect(await studentsOf(course)).toEqual([student._id]);
      await deliver(refundEvent(payment, amount));
      expect((await earnings()).netEarningsPaise).toBe(net);
      await expectReconciled();
    }
    expect(await studentsOf(course)).toEqual([]);
  });

  it('the same refund reported many times at once is deducted once', async () => {
    const { payment } = await buy([await newCourse(tutor)]);
    const refund = refundEvent(payment, 20000);
    const again = () => event(refund.data.object, 'refund.updated');
    const results = await Promise.all([refund, refund, refund, again(), again()].map(deliver));
    expect(results.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect((await earnings()).refundsPaise).toBe(4000);
    await expectReconciled();
  });

  it('different refunds of one payment at once are all deducted', async () => {
    const { payment } = await buy([await newCourse(tutor)]);
    await Promise.all([10000, 15000, 5000].map((amount) => deliver(refundEvent(payment, amount))));
    expect((await earnings()).refundsPaise).toBe(6000);
    await expectReconciled();
  });

  it('refunds and sales at the same time stay consistent', async () => {
    const course = await newCourse(tutor);
    const purchases = [];
    for (let i = 0; i < 6; i++) purchases.push(await buy([course]));
    await Promise.all([
      ...purchases.slice(0, 3).map(({ payment }) => deliver(refundEvent(payment, 50000))),
      buy([course]), buy([course]), payout('100'),
    ]);
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 80000, refundsPaise: 30000, simulatedPayoutsPaise: 10000, availableBalancePaise: 40000 });
    await expectReconciled();
  });

  it('a refund of a whole cart is shared among its instructors', async () => {
    const other = await newTutor();
    const { payment } = await buy([await newCourse(tutor), await newCourse(other, 300)]);
    await deliver(refundEvent(payment, 80000));
    expect([(await earnings()).refundsPaise, (await earnings(other)).refundsPaise]).toEqual([10000, 6000]);
    await expectReconciled(); await expectReconciled(other);
  });

  it('part of a cart is not guessed: it waits until the refund names its order', async () => {
    const other = await newTutor();
    const { student, payment } = await buy([await newCourse(tutor), await newCourse(other)]);
    const unclear = refundEvent(payment, 50000);
    expect((await deliver(unclear)).status).toBe(200);
    expect([(await earnings()).refundsPaise, (await earnings(other)).refundsPaise]).toEqual([0, 0]);
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${unclear.data.object.id}.*metadata`)));

    const order = (await ordersOf(student._id)).find((o: any) => String(o.tutorId) === other);
    await deliver(event({ ...unclear.data.object, metadata: { orderId: String(order._id) } }, 'refund.updated'));
    expect([(await earnings()).refundsPaise, (await earnings(other)).refundsPaise]).toEqual([0, 10000]);
    await expectReconciled(); await expectReconciled(other);
  });

  it.each([['pending', 'refund.created'], ['requires_action', 'refund.created'], ['failed', 'refund.failed'], ['canceled', 'refund.updated']])(
    'a %s refund changes nothing', async (status, type) => {
      const { payment } = await buy([await newCourse(tutor)]);
      expect((await deliver(refundEvent(payment, 50000, { status }, type))).status).toBe(200);
      expect((await earnings()).netEarningsPaise).toBe(10000);
    });

  it('a refund that arrives before its payment is refused, so that Stripe sends it again', async () => {
    const student = await newStudent();
    const course = await newCourse(tutor);
    const res = await request(app).post('/api/user/stripepayment').set(student.auth).send({ cartItems: [{ courseId: course }] });
    const paid = stripe.pay(res.body.data.url);
    const refund = refundEvent(paid.data.object.payment_intent!, 50000);
    expect((await deliver(refund)).status).toBe(409);
    await deliver(paid);
    expect((await deliver(refund)).status).toBe(200);
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 10000, netEarningsPaise: 0 });
  });

  it('more than was paid is never deducted', async () => {
    const { payment } = await buy([await newCourse(tutor)]);
    await deliver(refundEvent(payment, 50001));
    await deliver(refundEvent('pi_unknown', 50000));
    expect((await earnings()).netEarningsPaise).toBe(10000);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('pi_unknown'));
  });

  it('refunding the duplicate payment changes no earnings and keeps access', async () => {
    const course = await newCourse(tutor);
    const { student } = await buy([course]);
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'duplicate', paymentIntentId: 'pi_twice', sessionId: 'cs_twice' });
    expect((await earnings()).netEarningsPaise).toBe(10000);
    await deliver(refundEvent('pi_twice', 50000));
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 10000, refundsPaise: 0, netEarningsPaise: 10000 });
    expect(await studentsOf(course)).toEqual([student._id]);
    await expectReconciled();
  });

  it('refunding the original instead lets the duplicate payment take its place', async () => {
    const course = await newCourse(tutor);
    const { student, payment } = await buy([course]);
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'duplicate', paymentIntentId: 'pi_kept', sessionId: 'cs_kept' });
    await deliver(refundEvent(payment, 50000));
    expect((await ordersOf(student._id)).map((o: any) => o.status).sort()).toEqual(['completed', 'refunded']);
    expect(await studentsOf(course)).toEqual([student._id]);
    expect((await earnings()).netEarningsPaise).toBe(10000);
    await expectReconciled();
  });

  it('orders of the old version are found through their Stripe session', async () => {
    const course = await newCourse(tutor);
    const student = await newStudent();
    stripe.sessions.set('cs_legacy', { id: 'cs_legacy', payment_intent: 'pi_legacy' });
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', sessionId: 'cs_legacy' });
    await Instructor.updateOne({ _id: tutor }, { currentBalance: 100 });
    await deliver(refundEvent('pi_legacy', 50000));
    expect(await earnings()).toMatchObject({ grossEarningsPaise: 10000, refundsPaise: 10000 });
    await expectReconciled();
  });
});

describe('simulated payouts', () => {
  beforeEach(async () => { await buy([await newCourse(tutor, 2500)]); }); // available: 500.00

  it('reduce the available balance, are labelled, and never contact Stripe', async () => {
    const calls = stripe.create.mock.calls.length;
    const res = await payout('199.99');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ simulated: true, amountPaise: 19999 });
    expect(res.body.message).toMatch(/simulated.*no money/i);
    expect(await earnings()).toMatchObject({ netEarningsPaise: 50000, simulatedPayoutsPaise: 19999, availableBalancePaise: 30001, actualPayoutsSupported: false });
    expect((await history()).entries[0]).toMatchObject({ type: 'simulated_payout', amountPaise: -19999 });
    expect(stripe.create).toHaveBeenCalledTimes(calls);
    await expectReconciled();
  });

  it('many at once cannot exceed the balance', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => payout('150')));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, 409, 409, 409, 409, 409]);
    expect((await earnings()).availableBalancePaise).toBe(5000);
    await expectReconciled();
  });

  it('a repeated request pays out once; reusing its id for another amount is refused', async () => {
    const id = randomUUID();
    const results = await Promise.all([payout('100', id), payout('100', id), payout('100', id)]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data._id)).size).toBe(1);
    expect((await payout('200', id)).status).toBe(409);
    expect((await earnings()).simulatedPayoutsPaise).toBe(10000);
  });

  it.each(['0', '-1', '1.001', '500.01', 'abc', '', null, undefined, '1e2', { $gt: 0 }, 'Infinity'])('refuse the amount %j', async (amount) => {
    expect([400, 409]).toContain((await payout(amount)).status);
    expect((await earnings()).simulatedPayoutsPaise).toBe(0);
  });

  it('a refund after a payout leaves a negative balance, which blocks payouts', async () => {
    const { payment } = await buy([await newCourse(tutor, 500)]); // available: 600.00
    await payout('600');
    await deliver(refundEvent(payment, 50000));
    expect((await earnings()).availableBalancePaise).toBe(-10000);
    expect((await payout('1')).status).toBe(409);
    await expectReconciled();
  });

  it('students cannot use them, and a real payout stays unavailable', async () => {
    const student = await newStudent();
    expect((await request(app).post('/api/instructor/payouts/simulated').set(student.auth).send({ amount: '1', requestId: randomUUID() })).status).toBe(403);
    expect((await request(app).post('/api/instructor/create-checkout-session').set(asTutor(tutor)).send({ amount: 1 })).status).toBe(503);
  });
});
