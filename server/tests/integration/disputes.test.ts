import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Lesson from '../../models/Lesson';
import { getEarnings, simulatePayout } from '../../services/earningsService';
import { socketService } from '../../utils/socketService';
import {
  addToCart, balanceOf, connect, disconnect, newCourse, newId, newStudent, newTutor, ordersOf, studentsOf,
} from './helpers/database';
import { deliver, disputeEvent, fakeStripe, refundEvent } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

let stripe: ReturnType<typeof fakeStripe>;

beforeAll(async () => { await connect(); });
afterAll(disconnect);
beforeEach(() => {
  stripe = fakeStripe();
  vi.spyOn(socketService, 'emitNotification').mockImplementation(() => undefined);
});

/** A student who has bought the given courses (one per tutor), fulfilled, with a real payment id. */
const buy = async (fees: number[]) => {
  const tutors = await Promise.all(fees.map(() => newTutor()));
  const courses = await Promise.all(fees.map((fee, i) => newCourse(tutors[i], fee)));
  for (const course of courses) {
    await Lesson.create({ courseId: course, lessonTitle: 'L', lessonDescription: 'd', lessonVideo: `https://video.test/${course}` });
  }
  const student = await newStudent();
  for (const course of courses) await addToCart(student._id, course);
  const res = await request(app).post('/api/user/stripepayment').set(student.auth)
    .send({ cartItems: courses.map((courseId) => ({ courseId })) });
  expect(res.status).toBe(200);
  const paid = stripe.pay(res.body.data.url);
  expect((await deliver(paid)).status).toBe(200);
  return { tutors, courses, student, pi: paid.data.object.payment_intent as string, session: paid.data.object };
};

const hasAccess = async (student: { _id: string; auth: any }, course: string) => {
  const res = await request(app).get(`/api/user/view-lessons/${course}`).set(student.auth);
  return JSON.stringify(res.body).includes(`https://video.test/${course}`);
};
const available = async (tutor: string) => (await getEarnings(tutor)).availableBalancePaise;
const reserved = async (tutor: string) => (await getEarnings(tutor)).disputedReservedPaise;

describe('an opened dispute', () => {
  it('suspends access and reserves the share, without touching the stored balance', async () => {
    const { tutors: [tutor], courses: [course], student, pi } = await buy([500]);
    expect(await hasAccess(student, course)).toBe(true);
    expect(await balanceOf(tutor)).toBe(100);

    expect((await deliver(disputeEvent(pi, 50000, 'needs_response'))).status).toBe(200);

    expect(await hasAccess(student, course)).toBe(false);          // access suspended
    expect(await studentsOf(course)).toEqual([]);                  // off the roster too
    expect(await balanceOf(tutor)).toBe(100);                      // stored balance unchanged
    expect(await available(tutor)).toBe(0);                        // but nothing is withdrawable
    expect(await reserved(tutor)).toBe(10000);
    expect((await ordersOf(student._id))[0].status).toBe('completed');
  });

  it('cannot be withdrawn while it is open', async () => {
    const { tutors: [tutor], pi } = await buy([500]);
    await deliver(disputeEvent(pi, 50000, 'needs_response'));
    await expect(simulatePayout(tutor, '100', newId())).rejects.toMatchObject({ statusCode: 409 });
    await expect(simulatePayout(tutor, '0.01', newId())).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('a lost dispute', () => {
  it('revokes access and permanently reverses the 20% share', async () => {
    const { tutors: [tutor], courses: [course], student, pi } = await buy([500]);
    const id = `dp_${newId()}`;
    expect((await deliver(disputeEvent(pi, 50000, 'needs_response', { id }))).status).toBe(200);
    expect((await deliver(disputeEvent(pi, 50000, 'lost', { id }))).status).toBe(200);

    expect(await hasAccess(student, course)).toBe(false);
    expect(await studentsOf(course)).toEqual([]);
    expect(await balanceOf(tutor)).toBe(0);     // share reversed for good
    expect(await available(tutor)).toBe(0);
    expect(await reserved(tutor)).toBe(0);       // no longer reserved; it is lost
    expect((await getEarnings(tutor)).disputesLostPaise).toBe(10000);
  });
});

describe('a won dispute', () => {
  it('restores access and releases the reservation, the balance intact', async () => {
    const { tutors: [tutor], courses: [course], student, pi } = await buy([500]);
    const id = `dp_${newId()}`;
    await deliver(disputeEvent(pi, 50000, 'needs_response', { id }));
    expect(await hasAccess(student, course)).toBe(false);

    expect((await deliver(disputeEvent(pi, 50000, 'won', { id }))).status).toBe(200);
    expect(await hasAccess(student, course)).toBe(true);    // access restored
    expect(await studentsOf(course)).toEqual([student._id]);
    expect(await balanceOf(tutor)).toBe(100);
    expect(await available(tutor)).toBe(10000);             // withdrawable again
    expect(await reserved(tutor)).toBe(0);
  });
});

describe('a partial dispute of one course in a multi-course checkout', () => {
  it('touches only the disputed course, leaving the others accessible and their share intact', async () => {
    // One payment, two courses, same tutor via two separate purchases would differ; here two tutors.
    const { tutors, courses, student, pi } = await buy([500, 300]); // ₹500 and ₹300
    // Dispute only the ₹300 course (its charge is 30000 paise), which matches exactly one order.
    expect((await deliver(disputeEvent(pi, 30000, 'lost'))).status).toBe(200);

    expect(await hasAccess(student, courses[0])).toBe(true);   // ₹500 course untouched
    expect(await hasAccess(student, courses[1])).toBe(false);  // ₹300 course revoked
    expect(await balanceOf(tutors[0])).toBe(100);              // 20% of 500
    expect(await balanceOf(tutors[1])).toBe(0);                // 20% of 300 reversed
  });
});

describe('a full chargeback of a multi-course checkout', () => {
  it('disputes every course of the payment', async () => {
    const { tutors, courses, student, pi } = await buy([500, 300]);
    expect((await deliver(disputeEvent(pi, 80000, 'needs_response'))).status).toBe(200); // 50000 + 30000
    for (const course of courses) expect(await hasAccess(student, course)).toBe(false);
    expect(await available(tutors[0])).toBe(0);
    expect(await available(tutors[1])).toBe(0);
  });
});

describe('a dispute after a simulated payout', () => {
  it('drives the available balance negative and still blocks a further payout', async () => {
    const { tutors: [tutor], pi } = await buy([500]);
    await simulatePayout(tutor, '100', newId());   // withdraws the whole ₹100 share
    expect(await available(tutor)).toBe(0);

    expect((await deliver(disputeEvent(pi, 50000, 'lost'))).status).toBe(200);
    expect(await available(tutor)).toBe(-10000);   // paid out money that was then charged back
    expect(await balanceOf(tutor)).toBe(-100);
    await expect(simulatePayout(tutor, '0.01', newId())).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('a refund and a dispute on the same order', () => {
  it('never reverse more than the share between them', async () => {
    const { tutors: [tutor], pi } = await buy([500]); // share ₹100 (10000 paise)
    // Refund half the payment first (25000 paise -> 5000 paise of share).
    expect((await deliver(refundEvent(pi, 25000))).status).toBe(200);
    expect(await balanceOf(tutor)).toBe(50);

    // Then lose a dispute for the whole charge. Only the remaining 5000 paise of share can be lost.
    expect((await deliver(disputeEvent(pi, 50000, 'lost'))).status).toBe(200);
    expect(await balanceOf(tutor)).toBe(0);          // not -50: the refund share is not taken twice
    expect(await available(tutor)).toBe(0);
    const earnings = await getEarnings(tutor);
    expect(earnings.refundsPaise + earnings.disputesLostPaise).toBe(10000);
  });
});

describe('repeated and out-of-order deliveries', () => {
  it('apply a chargeback once however many times it is delivered', async () => {
    const { tutors: [tutor], pi } = await buy([500]);
    const id = `dp_${newId()}`;
    const open = disputeEvent(pi, 50000, 'needs_response', { id });
    const lost = disputeEvent(pi, 50000, 'lost', { id });
    const results = await Promise.all([open, open, lost, lost, open].map(deliver));
    expect(results.every((r) => r.status === 200)).toBe(true);
    await Promise.all([lost, open, lost].map(deliver));
    expect(await balanceOf(tutor)).toBe(0);     // reversed exactly once
    expect((await getEarnings(tutor)).disputesLostPaise).toBe(10000);
  });

  it('settle correctly when the closing event arrives before the opening one', async () => {
    const { tutors: [tutor], courses: [course], student, pi } = await buy([500]);
    const id = `dp_${newId()}`;
    expect((await deliver(disputeEvent(pi, 50000, 'lost', { id }))).status).toBe(200); // closed first
    expect(await balanceOf(tutor)).toBe(0);
    expect(await hasAccess(student, course)).toBe(false);
    // A late "created" for the same, already-decided dispute changes nothing.
    expect((await deliver(disputeEvent(pi, 50000, 'needs_response', { id }))).status).toBe(200);
    expect(await balanceOf(tutor)).toBe(0);
    expect(await hasAccess(student, course)).toBe(false);
  });
});

describe('a dispute that arrives before the payment is reconciled', () => {
  it('is retried (409) and then applies once the order is fulfilled', async () => {
    // Pay on Stripe but do not deliver the completed event yet: the order stays pending.
    const tutor = await newTutor();
    const course = await newCourse(tutor, 500);
    const student = await newStudent();
    await addToCart(student._id, course);
    const res = await request(app).post('/api/user/stripepayment').set(student.auth).send({ cartItems: [{ courseId: course }] });
    const paid = stripe.pay(res.body.data.url);
    const pi = paid.data.object.payment_intent as string;

    expect((await deliver(disputeEvent(pi, 50000, 'needs_response'))).status).toBe(409); // wait for the payment
    expect((await ordersOf(student._id))[0].status).toBe('pending');

    expect((await deliver(paid)).status).toBe(200);                 // now the payment is processed
    expect((await deliver(disputeEvent(pi, 50000, 'needs_response'))).status).toBe(200);
    expect(await hasAccess(student, course)).toBe(false);
    expect(await reserved(tutor)).toBe(10000);
  });
});
