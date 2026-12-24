import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Course from '../../models/Course';
import Orders from '../../models/Orders';
import { asTutor, balanceOf, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';
import { deliver, fakeStripe, refundEvent } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

let stripe: ReturnType<typeof fakeStripe>;
let tutor: string, course: string;
let student: Awaited<ReturnType<typeof newStudent>>;

beforeAll(connect);
afterAll(disconnect);
beforeEach(async () => {
  stripe = fakeStripe();
  tutor = await newTutor();
  course = await newCourse(tutor);
  student = await newStudent();
});

const remove = (id = course, who = tutor) => request(app).delete(`/api/instructor/courses/${id}`).set(asTutor(who));
const checkout = (who = student) => request(app).post('/api/user/stripepayment').set(who.auth).send({ cartItems: [{ courseId: course }] });
const exists = async () => (await Course.exists({ _id: course })) !== null;
const expectBlocked = async (reason: RegExp) => {
  const res = await remove();
  expect(res.status).toBe(409);
  expect(res.body.message).toMatch(reason);
  expect(await exists()).toBe(true);
};
const order = (extra: object) => insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, ...extra });
const longAgo = new Date(Date.now() - 25 * 3600 * 1000);

describe('deleting a course', () => {
  it('works when nobody bought it', async () => {
    expect((await remove()).status).toBe(200);
    expect(await exists()).toBe(false);
  });

  it.each([['completed'], ['success'], ['duplicate'], [undefined]])('is blocked by a paid order with status %s', async (status) => {
    await order({ ...(status && { status }) });
    await expectBlocked(/bought/);
  });

  it('is blocked by an enrolled student even without an order', async () => {
    await Course.updateOne({ _id: course }, { students: [student._id] });
    await expectBlocked(/bought/);
  });

  it.each(['failed', 'expired'])('is not blocked by an %s order', async (status) => {
    await order({ status });
    expect((await remove()).status).toBe(200);
  });

  it('is blocked while a payment is open, then by the purchase, and allowed after a full refund', async () => {
    const res = await checkout();
    await expectBlocked(/paying/);
    const paid = stripe.pay(res.body.data.url);
    await expectBlocked(/paying/);
    await deliver(paid);
    await expectBlocked(/bought/);
    await deliver(refundEvent(paid.data.object.payment_intent!, 50000));
    expect((await remove()).status).toBe(200);
    // The financial record survives the course.
    const history = await request(app).get('/api/instructor/earnings/history').set(asTutor(tutor));
    expect(history.body.data.entries.map((e: any) => e.courseTitle)).toEqual(['Deleted course', 'Deleted course']);
  });

  it('another instructor cannot, and learns nothing about its orders', async () => {
    await order({ status: 'completed' });
    const res = await remove(course, await newTutor());
    expect(res.status).toBe(404);
    expect(res.body.message).not.toMatch(/bought|paying/);
    expect(await exists()).toBe(true);
  });
});

describe('payments abandoned more than a day ago', () => {
  it.each([['expired', 200], ['complete', 409], ['open', 409]])('a session that is %s at Stripe answers %i', async (status, expected) => {
    const sessionId = `cs_${newId()}`;
    stripe.sessions.set(sessionId, { id: sessionId, status });
    await order({ status: 'pending', holdsCourse: true, checkoutId: newId(), sessionId, createdAt: longAgo });
    expect((await remove()).status).toBe(expected);
  });

  it('stay open while Stripe cannot be asked, with the usual explanation', async () => {
    await order({ status: 'pending', holdsCourse: true, checkoutId: newId(), sessionId: 'cs_unreachable', createdAt: longAgo });
    await expectBlocked(/paying/);
  });

  it('a checkout whose server died before Stripe answered does not block for ever', async () => {
    await order({ status: 'pending', holdsCourse: true, checkoutId: newId(), createdAt: longAgo });
    expect((await remove()).status).toBe(200);
  });
});

describe('checkout and deletion at the same moment', () => {
  // The order of arrival is varied, because the losing side depends on it.
  it.each(Array.from({ length: 12 }, (_, i) => [i % 4 * 4]))('never sells a deleted course (deletion %i ms later)', async (delay) => {
    const others = await Promise.all([newStudent(), newStudent()]);
    const [deleted, ...sales] = await Promise.all([
      new Promise((resolve) => setTimeout(resolve, delay)).then(() => remove()),
      ...[student, ...others].map((who) => checkout(who).then((res) => res)),
    ]);
    const sold = sales.filter((res) => res.status === 200);
    if (deleted.status === 200) {
      expect(sold).toHaveLength(0);
      expect(await Orders.countDocuments({ courseId: course, status: 'pending' })).toBe(0);
    } else {
      expect(deleted.status).toBe(409);
      expect(await exists()).toBe(true);
      expect(sold).toHaveLength(3);
      for (const res of sold) expect((await deliver(stripe.pay(res.body.data.url))).status).toBe(200);
      expect(await balanceOf(tutor)).toBe(300);
    }
  });

  it('forced to overlap: a deletion that has already checked for orders loses to a new checkout', async () => {
    // Holds the deletion between its check and its commit.
    const findOneAndDelete = Course.findOneAndDelete.bind(Course);
    let attempts = 0;
    vi.spyOn(Course, 'findOneAndDelete').mockImplementation(((...args: any[]) => {
      attempts += 1;
      const first = attempts === 1;
      return { lean: () => (async () => {
        if (first) expect((await checkout()).status).toBe(200);
        return (findOneAndDelete as any)(...args).lean();
      })() };
    }) as any);
    await expectBlocked(/paying/);
    expect(attempts).toBe(1);
    expect(mongoose.connection.readyState).toBe(1);
  });
});
