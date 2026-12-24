import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Orders from '../../models/Orders';
import { balanceOf, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor, ordersOf, studentsOf } from './helpers/database';
import { deliver, event, fakeStripe } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

let stripe: ReturnType<typeof fakeStripe>;
let tutor: string, node: string, react: string, vue: string;
let student: Awaited<ReturnType<typeof newStudent>>;

beforeAll(connect);
afterAll(disconnect);
beforeEach(async () => {
  stripe = fakeStripe();
  tutor = await newTutor();
  [node, react, vue] = [await newCourse(tutor), await newCourse(tutor), await newCourse(tutor)];
  student = await newStudent();
});

const checkout = (...courses: string[]) =>
  request(app).post('/api/user/stripepayment').set(student.auth).send({ cartItems: courses.map((courseId) => ({ courseId })) });
const statuses = async () => (await ordersOf(student._id)).map((o: any) => o.status).sort();

/** However the requests interleave, at most one page may take money for a course. */
const expectOnePayablePage = (results: any[]) => {
  const urls = results.filter((r) => r.status === 200).map((r) => r.body.data.url);
  const open = stripe.open().map((s) => s.url);
  expect(open).toHaveLength(1);
  expect(urls).toContain(open[0]);
  for (const r of results) expect([200, 409]).toContain(r.status);
};

describe('checkouts in several windows', () => {
  it.each([1, 2, 3, 4, 5])('started at the same moment leave one payable page (run %i)', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => checkout(node)));
    expectOnePayablePage(results);
    expect((await statuses()).filter((s: string) => s === 'pending')).toHaveLength(1);

    expect((await deliver(stripe.pay(stripe.open()[0].url))).status).toBe(200);
    expect((await statuses()).filter((s: string) => s === 'completed')).toHaveLength(1);
    expect(await balanceOf(tutor)).toBe(100);
  });

  it.each([[0], [10], [18]])('the second started %i ms into the first one\'s call to Stripe leaves one payable page', async (delay) => {
    const first = checkout(node, react).then((res) => res);
    await vi.waitFor(() => expect(stripe.create).toHaveBeenCalledTimes(1), { interval: 1 });
    await new Promise((resolve) => setTimeout(resolve, delay));
    expectOnePayablePage([await checkout(react, vue), await first]);
  });

  it('with overlapping carts leave one payable page', async () => {
    const results = await Promise.all([checkout(node, react), checkout(react, vue), checkout(vue, node)]);
    expectOnePayablePage(results);
    expect(await Orders.countDocuments({ studentId: student._id, status: 'pending' })).toBe(2);
  });

  it('the second closes the first', async () => {
    const first = await checkout(node);
    const second = await checkout(node);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(() => stripe.pay(first.body.data.url)).toThrow('expired');
    await deliver(stripe.pay(second.body.data.url));
    expect(await statuses()).toEqual(['completed', 'expired']);
  });

  it('do not disturb a checkout for other courses or another student', async () => {
    await checkout(node);
    await checkout(react);
    student = await newStudent();
    await checkout(node);
    expect(stripe.open()).toHaveLength(3);
  });

  it('a new one is refused while a payment waits for its event', async () => {
    const first = await checkout(node);
    const paid = stripe.pay(first.body.data.url);
    const second = await checkout(node);
    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/being confirmed/);
    expect(stripe.create).toHaveBeenCalledTimes(1);
    expect((await deliver(paid)).status).toBe(200);
    expect(await statuses()).toEqual(['completed']);
    expect((await checkout(node)).status).toBe(409); // already owned
  });

  it('paying in the first while opening the second never sells the course twice', async () => {
    const first = await checkout(node);
    const [second, paid] = await Promise.all([
      checkout(node),
      new Promise<any>((resolve) => setTimeout(() => {
        try { resolve(stripe.pay(first.body.data.url)); } catch { resolve(null); }
      }, 5)),
    ]);
    if (paid) await deliver(paid);
    if (second.status === 200) await deliver(stripe.pay(second.body.data.url));
    expect((await statuses()).filter((s: string) => s === 'completed')).toHaveLength(1);
    expect(await balanceOf(tutor)).toBe(100);
  });
});

describe('interrupted checkouts', () => {
  it('Stripe refusing to open a page leaves the student free to try again', async () => {
    stripe.create.mockRejectedValueOnce(new Error('Stripe is down'));
    expect((await checkout(node)).status).toBe(502);
    expect((await checkout(node)).status).toBe(200);
    expect(await statuses()).toEqual(['failed', 'pending']);
  });

  it('a server that died before saving the session does not block the course', async () => {
    await insertOrder({ studentId: student._id, courseId: node, tutorId: tutor, amount: 500, status: 'pending', checkoutId: newId(), holdsCourse: true });
    expect((await checkout(node)).status).toBe(200);
    expect(await statuses()).toEqual(['expired', 'pending']);
  });

  it('a session Stripe already expired does not block the course', async () => {
    const first = await checkout(node);
    stripe.sessions.get(first.body.data.url.split('/').pop()).status = 'expired';
    expect((await checkout(node)).status).toBe(200);
  });

  it('nothing new is opened when Stripe cannot close the old page', async () => {
    const first = await checkout(node);
    stripe.expire.mockRejectedValueOnce(new Error('network'));
    expect((await checkout(node)).status).toBe(502);
    expect(stripe.open().map((s) => s.url)).toEqual([first.body.data.url]);
    expect(await statuses()).toEqual(['pending']);
  });

  it('an expired event frees the course', async () => {
    const first = await checkout(node);
    const [session] = stripe.sessions.values();
    session.status = 'expired';
    expect((await deliver(event(session, 'checkout.session.expired'))).status).toBe(200);
    expect(await statuses()).toEqual(['expired']);
    expect(await studentsOf(node)).toEqual([]);
    expect(first.status).toBe(200);
    expect((await checkout(node)).status).toBe(200);
  });
});

describe('orders from older versions', () => {
  it.each([['completed'], ['success'], [undefined]])('with status %s still count as bought', async (status) => {
    await insertOrder({ studentId: student._id, courseId: node, tutorId: tutor, amount: 500, sessionId: 'cs_old', ...(status && { status }) });
    expect((await checkout(node)).status).toBe(409);
    const history = await request(app).get('/api/user/orders').set(student.auth);
    expect(JSON.stringify(history.body)).toContain(node);
  });
});

describe('database constraints', () => {
  const order = (extra: object) => ({ studentId: student._id, courseId: node, tutorId: tutor, amount: 500, status: 'pending', ...extra });
  const duplicateKey = { code: 11000 };

  it('one open or paid order per student and course', async () => {
    await insertOrder(order({ holdsCourse: true }));
    await expect(insertOrder(order({ holdsCourse: true, status: 'completed' }))).rejects.toMatchObject(duplicateKey);
    await insertOrder(order({ holdsCourse: false, status: 'expired' }));
  });

  it('one order per course in a payment and in a checkout', async () => {
    await insertOrder(order({ paymentIntentId: 'pi_1', checkoutId: 'c_1' }));
    await expect(insertOrder(order({ paymentIntentId: 'pi_1' }))).rejects.toMatchObject(duplicateKey);
    await expect(insertOrder(order({ checkoutId: 'c_1' }))).rejects.toMatchObject(duplicateKey);
    await insertOrder(order({ paymentIntentId: 'pi_1', checkoutId: 'c_1', courseId: react }));
  });

  it('can be added to a database that already holds duplicate purchases', async () => {
    const collection = mongoose.connection.collection('orders');
    await collection.dropIndexes();
    for (const status of ['completed', 'completed', 'success']) await insertOrder(order({ status, sessionId: 'cs_old' }));
    await expect(Orders.createIndexes()).resolves.not.toThrow();
    const unique = (await collection.indexes()).filter((index) => index.unique);
    expect(unique).toHaveLength(3);
  });
});
