import { fork } from 'child_process';
import path from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Instructor from '../../models/Instructor';
import Lesson from '../../models/Lesson';
import { logger } from '../../utils/logger';
import { socketService } from '../../utils/socketService';
import { testEnv } from '../helpers/testEnv';
import {
  addToCart, balanceOf, cartOf, connect, disconnect, failNext, insertOrder, newCourse, newId, newStudent, newTutor,
  ordersOf, stopFailing, studentsOf,
} from './helpers/database';
import { deliver, event, fakeStripe } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

let uri: string;
let stripe: ReturnType<typeof fakeStripe>;
let notify: any;

beforeAll(async () => { uri = await connect(); });
afterAll(disconnect);
beforeEach(() => {
  stripe = fakeStripe();
  notify = vi.spyOn(socketService, 'emitNotification').mockImplementation(() => undefined);
});
afterEach(stopFailing);

/** A student with the courses in the cart, who has paid. Stripe has not told the server yet. */
const paidCheckout = async (courses: string[]) => {
  const student = await newStudent();
  for (const course of courses) await addToCart(student._id, course);
  const res = await request(app).post('/api/user/stripepayment').set(student.auth)
    .send({ cartItems: courses.map((courseId) => ({ courseId })) });
  expect(res.status).toBe(200);
  return { student, paid: stripe.pay(res.body.data.url) };
};

const expectUntouched = async (student: string, courses: string[], tutors: string[], balance = 0) => {
  for (const order of await ordersOf(student)) expect(order.status).toBe('pending');
  for (const course of courses) expect(await studentsOf(course)).toEqual([]);
  for (const tutor of tutors) expect(await balanceOf(tutor)).toBe(balance);
  expect(await cartOf(student)).toBe(courses.length);
  expect(notify).not.toHaveBeenCalled();
};

const expectFulfilledOnce = async (student: string, course: string, tutor: string, balance: number) => {
  const orders = await ordersOf(student);
  expect(orders.map((o: any) => o.status)).toEqual(['completed']);
  expect(await studentsOf(course)).toEqual([student]);
  expect(await balanceOf(tutor)).toBe(balance);
  expect(await cartOf(student)).toBe(0);
};

describe('a verified payment', () => {
  it('completes the orders, enrols, empties the cart and credits 20% to each instructor', async () => {
    const [ann, bob] = [await newTutor(0.1 + 0.2), await newTutor(10)]; // 0.30000000000000004, left by older sums
    const courses = [await newCourse(ann, 19.99), await newCourse(ann, 0.1), await newCourse(bob, 1.15)];
    const { student, paid } = await paidCheckout(courses);
    await expect(deliver(paid)).resolves.toMatchObject({ status: 200, body: { received: true } });

    for (const order of await ordersOf(student._id)) {
      expect(order).toMatchObject({ status: 'completed', sessionId: paid.data.object.id, paymentIntentId: paid.data.object.payment_intent });
    }
    for (const course of courses) expect(await studentsOf(course)).toEqual([student._id]);
    expect(await balanceOf(ann)).toBe(4.32); // 0.30 + 4.00 + 0.02
    expect(await balanceOf(bob)).toBe(10.23);
    expect(await cartOf(student._id)).toBe(0);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('completes a free checkout without a payment', async () => {
    const tutor = await newTutor(5);
    const course = await newCourse(tutor, 0);
    const { student, paid } = await paidCheckout([course]);
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 5);
  });

  it('keeps the price agreed at checkout', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor, 500);
    const { student, paid } = await paidCheckout([course]);
    await mongoose.model('Course').updateOne({ _id: course }, { courseFee: 9000 });
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('is what unlocks the course: a pending order does not', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    await Lesson.create({ courseId: course, lessonTitle: 'Intro', lessonDescription: 'd', lessonVideo: 'https://video.test/1' });
    const { student, paid } = await paidCheckout([course]);
    const video = async () => (await request(app).get(`/api/user/view-lessons/${course}`).set(student.auth)).body.data[0].lessonVideo;
    expect(await video()).toBeUndefined();
    await deliver(paid);
    expect(await video()).toBe('https://video.test/1');
  });
});

describe('repeated deliveries', () => {
  it('the same event ten times at once credits once', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    const results = await Promise.all(Array.from({ length: 10 }, () => deliver(paid)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    await expectFulfilledOnce(student._id, course, tutor, 100);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await mongoose.connection.collection('stripeevents').countDocuments({ _id: paid.id as any })).toBe(1);
  });

  it('different events for one payment credit once', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    const results = await Promise.all([paid, event(paid.data.object), event(paid.data.object)].map(deliver));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('a late "expired" event does not undo a purchase, in any order', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    const expired = event(paid.data.object, 'checkout.session.expired');
    await Promise.all([deliver(expired), deliver(paid), deliver(expired)]);
    await deliver(expired);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });
});

describe('concurrent payments', () => {
  it('for one instructor lose no earnings', async () => {
    const tutor = await newTutor(0.1);
    const courses = await Promise.all(Array.from({ length: 4 }, () => newCourse(tutor, 19.99)));
    const checkouts = [];
    for (let i = 0; i < 20; i++) checkouts.push(await paidCheckout([courses[i % 4]]));
    const results = await Promise.all(checkouts.map(({ paid }) => deliver(paid)));
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(200));
    expect(await balanceOf(tutor)).toBe(80.1); // 0.10 + 20 x 4.00
    for (const course of courses) expect(await studentsOf(course)).toHaveLength(5);
  });

  it('for carts that share instructors in opposite order all succeed', async () => {
    const [ann, bob] = [await newTutor(), await newTutor()];
    const [a, b] = [await newCourse(ann), await newCourse(bob)];
    const checkouts = [];
    for (let i = 0; i < 8; i++) checkouts.push(await paidCheckout(i % 2 ? [a, b] : [b, a]));
    const results = await Promise.all(checkouts.map(({ paid }) => deliver(paid)));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect([await balanceOf(ann), await balanceOf(bob)]).toEqual([800, 800]);
  });
});

describe('rollback', () => {
  it('undoes the whole cart when its last course cannot be fulfilled, and the retry credits once', async () => {
    const [ann, bob] = [await newTutor(), await newTutor()];
    const courses = [await newCourse(ann), await newCourse(bob)];
    const { student, paid } = await paidCheckout(courses);
    const bobsAccount = await Instructor.collection.findOneAndDelete({ _id: new mongoose.Types.ObjectId(bob) });

    expect((await deliver(paid)).status).toBe(409);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(paid.data.object.payment_intent));
    await expectUntouched(student._id, courses, [ann]);

    await Instructor.collection.insertOne(bobsAccount as any);
    expect((await deliver(paid)).status).toBe(200);
    expect([await balanceOf(ann), await balanceOf(bob)]).toEqual([100, 100]);
  });

  // The server refuses the nth write of the transaction, so every partial state is tried.
  it.each([0, 1, 2, 3, 4])('leaves nothing behind when the database fails after %i writes', async (skip) => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    await mongoose.connection.db!.admin().command({
      configureFailPoint: 'failCommand', mode: { skip },
      data: { failCommands: ['insert', 'update', 'findAndModify', 'delete'], errorCode: 8000 },
    });
    const failed = await deliver(paid);
    await stopFailing();
    expect(failed.status).toBe(500);
    await expectUntouched(student._id, [course], [tutor]);

    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });
});

describe('transaction conflicts and lost connections', () => {
  const paidOnce = async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    return { tutor, course, ...(await paidCheckout([course])) };
  };

  it('retries write conflicts reported by the database', async () => {
    const { tutor, course, student, paid } = await paidOnce();
    await failNext(['update'], { errorCode: 112, errorLabels: ['TransientTransactionError'] }, 3);
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('credits once when the connection drops during the commit', async () => {
    const { tutor, course, student, paid } = await paidOnce();
    await failNext(['commitTransaction'], { closeConnection: true });
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('credits every payment once when the primary steps down while they arrive', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const checkouts = [];
    for (let i = 0; i < 10; i++) checkouts.push(await paidCheckout([course]));
    const admin = mongoose.connection.db!.admin();
    const deliveries = checkouts.map(({ paid }) => deliver(paid).then((r) => r.status));
    await admin.command({ replSetStepDown: 5, force: true }).catch(() => undefined);
    await Promise.all(deliveries);
    // Stripe repeats what failed, and may repeat what did not.
    const retried = await Promise.all(checkouts.map(({ paid }) => deliver(paid)));
    expect(retried.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await balanceOf(tutor)).toBe(1000);
    expect(await studentsOf(course)).toHaveLength(10);
  });
});

describe('a server killed while it handles a payment', () => {
  /** Runs a second server process, waits until it hangs at the commit, and kills it. */
  const killServer = async (when: 'before commit' | 'after commit', payload: string) => {
    const child = fork(path.join(__dirname, 'helpers/crashingServer.ts'), [uri, when, payload], {
      execArgv: ['-r', 'ts-node/register/transpile-only'], env: { ...process.env, ...testEnv }, silent: true,
    });
    let output = '';
    child.stderr!.on('data', (chunk) => { output += chunk; });
    await new Promise<void>((resolve, reject) => {
      child.once('message', () => resolve());
      child.once('exit', (code) => reject(new Error(`exited early with ${code}: ${output}`)));
    });
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
  };

  it('before the commit leaves nothing, and the retry fulfils once', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    await killServer('before commit', JSON.stringify(paid));
    await expectUntouched(student._id, [course], [tutor]);
    // The dead process still holds its locks until MongoDB ends its transaction.
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('after the commit but before answering Stripe is not credited again', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    await killServer('after commit', JSON.stringify(paid));
    await expectFulfilledOnce(student._id, course, tutor, 100);
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });
});

describe('orders that were closed before the payment arrived', () => {
  const closed = async (status: string) => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const checkout = await paidCheckout([course]);
    await mongoose.model('Orders').updateMany({ studentId: checkout.student._id }, { status, holdsCourse: false });
    return { tutor, course, ...checkout };
  };

  it.each(['expired', 'failed'])('that %s stay closed without a verified payment', async (status) => {
    const { tutor, course, student, paid } = await closed(status);
    const session = paid.data.object;
    for (const change of [
      { payment_status: 'unpaid' }, { payment_status: 'no_payment_required' }, { payment_status: undefined },
      { amount_total: 1 }, { currency: 'usd' }, { id: 'cs_another_session' },
    ]) {
      expect((await deliver(event({ ...session, ...change }))).status).toBe(400);
    }
    expect((await ordersOf(student._id))[0].status).toBe(status);
    expect(await studentsOf(course)).toEqual([]);
    expect(await balanceOf(tutor)).toBe(0);
  });

  it.each(['expired', 'failed'])('that %s are fulfilled once by a verified payment', async (status) => {
    const { tutor, course, student, paid } = await closed(status);
    expect((await deliver(paid)).status).toBe(200);
    await expectFulfilledOnce(student._id, course, tutor, 100);
  });

  it('waits, unchanged, while a newer checkout of the course is open', async () => {
    const { tutor, course, student, paid } = await closed('expired');
    const checkout = await request(app).post('/api/user/stripepayment').set(student.auth).send({ cartItems: [{ courseId: course }] });
    expect(checkout.status).toBe(200);
    expect((await deliver(paid)).status).toBe(500); // so Stripe tries again later
    expect(await balanceOf(tutor)).toBe(0);

    const newer = stripe.pay(checkout.body.data.url);
    expect((await deliver(newer)).status).toBe(200);
    expect((await deliver(paid)).status).toBe(200);
    expect((await ordersOf(student._id)).map((o: any) => o.status)).toEqual(['duplicate', 'completed']);
    expect(await balanceOf(tutor)).toBe(100);
  });

  it('a refused event is not remembered as processed', async () => {
    const { paid } = await closed('expired');
    await deliver({ ...paid, data: { object: { ...paid.data.object, amount_total: 1 } } });
    expect(await mongoose.connection.collection('stripeevents').countDocuments({ _id: paid.id as any })).toBe(0);
    expect((await deliver(paid)).status).toBe(200);
  });
});

describe('two payments for one course', () => {
  // The application prevents this. If it happens anyway, the student must be refunded, not robbed.
  const session = (checkoutId: string, sessionId: string) => ({
    id: sessionId, object: 'checkout.session', payment_status: 'paid', payment_intent: `pi_${checkoutId}`,
    currency: 'inr', amount_total: 50000, metadata: { type: 'course_purchase', checkoutId },
  });

  it('enrol and credit once, and mark the other for a refund', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    const events = [];
    for (const n of [1, 2]) {
      const checkoutId = newId();
      await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'pending', checkoutId, sessionId: `cs_${checkoutId}_${n}` });
      events.push(event(session(checkoutId, `cs_${checkoutId}_${n}`)));
    }
    const results = await Promise.all(events.map(deliver));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    await Promise.all(events.map(deliver));

    const orders = await ordersOf(student._id);
    expect(orders.map((o: any) => o.status).sort()).toEqual(['completed', 'duplicate']);
    const duplicate = orders.find((o: any) => o.status === 'duplicate');
    expect(duplicate.paymentIntentId).toMatch(/^pi_/);
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`refund.*${duplicate.paymentIntentId}`, 'i')));
    expect(await balanceOf(tutor)).toBe(100);
    expect(await studentsOf(course)).toEqual([student._id]);

    const history = await request(app).get('/api/user/orders').set(student.auth);
    expect(JSON.stringify(history.body)).not.toContain(String(duplicate._id));
  });

  it('an order completed by an older version counts as owned', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const { student, paid } = await paidCheckout([course]);
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'success', sessionId: 'cs_old' });
    expect((await deliver(paid)).status).toBe(200);
    expect((await ordersOf(student._id)).map((o: any) => o.status).sort()).toEqual(['duplicate', 'success']);
    expect(await balanceOf(tutor)).toBe(0);
  });
});
