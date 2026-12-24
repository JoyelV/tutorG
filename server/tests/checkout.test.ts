import request from 'supertest';
import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import Course from '../models/Course';
import Orders from '../models/Orders';
import { as, ids, mockAccounts, query } from './helpers/accounts';
import { testEnv } from './helpers/testEnv';

vi.mock('../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

// Transactions, and everything about simultaneous checkouts, are tested in tests/integration.
vi.mock('../utils/transaction', () => ({ inTransaction: (work: any) => work(null), isDuplicateKey: () => false }));

const sessions = Object.getPrototypeOf(new Stripe(testEnv.STRIPE_SECRET_KEY).checkout.sessions);
const courseId = (n: number) => n.toString(16).padStart(24, '0');
const NODE = courseId(1);
const REACT = courseId(2);
const course = (_id: string, courseFee: unknown, title = 'Course') =>
  ({ _id, title, courseFee, thumbnail: 'https://img.test/t.png', instructorId: ids.tutor });

let calls: string[];
let findCourses: any, findOrders: any, insertOrders: any, updateOrders: any, createSession: any;

/** The shop sells exactly these courses. */
const sell = (...courses: any[]) => findCourses.mockReturnValue(query(courses));
const checkout = (cartItems: unknown, extra = {}) =>
  request(app).post('/api/user/stripepayment').set(as.student()).send({ cartItems, ...extra });
const pending = () => insertOrders.mock.calls[0][0] as any[];
const stripeRequest = () => createSession.mock.calls[0][0] as any;

const expectNothingStarted = () => {
  expect(insertOrders).not.toHaveBeenCalled();
  expect(createSession).not.toHaveBeenCalled();
};

beforeEach(() => {
  mockAccounts();
  calls = [];
  findCourses = vi.spyOn(Course, 'find').mockReturnValue(query([]));
  findOrders = vi.spyOn(Orders, 'find').mockReturnValue(query([]));
  insertOrders = vi.spyOn(Orders, 'insertMany').mockImplementation((async () => { calls.push('orders'); return []; }) as any);
  // Every course is still on sale when the orders are saved.
  vi.spyOn(Course, 'updateMany').mockImplementation(((filter: any) => query({ matchedCount: filter._id.$in.length })) as any);
  updateOrders = vi.spyOn(Orders, 'updateMany').mockImplementation((() => { calls.push('update'); return query({ matchedCount: pending().length }); }) as any);
  createSession = vi.spyOn(sessions, 'create').mockImplementation(async () => {
    calls.push('stripe');
    return { id: 'cs_test_1', url: 'https://stripe.test/pay' };
  });
});

describe('price manipulation', () => {
  it('charges the stored price, whatever the browser says', async () => {
    sell(course(NODE, 5000, 'Real title'));
    const res = await checkout(
      [{ courseId: NODE, courseFee: 1, price: 1, amount: 1, title: 'Hacked', thumbnail: 'https://evil.test/x.png', studentId: ids.otherStudent }],
      { total: 1, discount: 99, currency: 'usd', coupon: 'FREE' },
    );
    expect(res.status).toBe(200);
    expect(res.body.data.url).toBe('https://stripe.test/pay');
    const [line] = stripeRequest().line_items;
    expect(line.price_data).toMatchObject({ currency: 'inr', unit_amount: 500000, product_data: { name: 'Real title', images: ['https://img.test/t.png'] } });
    expect(line.quantity).toBe(1);
    expect(stripeRequest()).not.toHaveProperty('discounts');
    expect(stripeRequest()).not.toHaveProperty('allow_promotion_codes');
    expect(pending()).toEqual([expect.objectContaining({ studentId: ids.student, courseId: NODE, tutorId: ids.tutor, amount: 5000, status: 'pending' })]);
    expect(JSON.stringify([stripeRequest(), pending()])).not.toMatch(/Hacked|evil|FREE/);
  });

  it('sends exact paise for decimal prices', async () => {
    sell(course(NODE, 19.99), course(REACT, 1.15));
    expect((await checkout([{ courseId: NODE }, { courseId: REACT }])).status).toBe(200);
    expect(stripeRequest().line_items.map((l: any) => l.price_data.unit_amount)).toEqual([1999, 115]);
    expect(pending().map((o) => o.amount)).toEqual([19.99, 1.15]);
  });

  it('refuses a stored price that is not whole paise instead of rounding it', async () => {
    sell(course(NODE, 499.999, 'Odd price'));
    const res = await checkout([{ courseId: NODE }]);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Odd price');
    expectNothingStarted();
  });

  it('allows a free course', async () => {
    sell(course(NODE, 0));
    expect((await checkout([{ courseId: NODE }])).status).toBe(200);
    expect(stripeRequest().line_items[0].price_data.unit_amount).toBe(0);
  });
});

describe('invalid carts', () => {
  it.each([
    ['missing', undefined], ['not a list', { courseId: NODE }], ['empty', []], ['holding null', [null]],
    ['holding an invalid id', [{ courseId: 'nope' }]], ['holding no id', [{}]],
    ['listing a course twice', [{ courseId: NODE }, { courseId: NODE }]],
    ['listing a course twice in different case', [{ courseId: 'ab'.repeat(12) }, { courseId: 'AB'.repeat(12) }]],
  ])('refuses a cart that is %s', async (_name, cart) => {
    expect((await checkout(cart)).status).toBe(400);
    expect(findCourses).not.toHaveBeenCalled();
    expectNothingStarted();
  });

  it.each([-1, 0, 2, 0.5, 1e9, '1', null])('refuses a quantity of %s', async (quantity) => {
    sell(course(NODE, 500));
    expect((await checkout([{ courseId: NODE, quantity }])).status).toBe(400);
    expectNothingStarted();
  });

  it('accepts a quantity of 1', async () => {
    sell(course(NODE, 500));
    expect((await checkout([{ courseId: NODE, quantity: 1 }])).status).toBe(200);
  });

  it('sells only published, approved courses, and all or nothing', async () => {
    sell(course(NODE, 500));
    const res = await checkout([{ courseId: NODE }, { courseId: REACT }]);
    expect(findCourses).toHaveBeenCalledWith({ _id: { $in: [NODE, REACT] }, status: 'published', isApproved: true });
    expect(res.status).toBe(409);
    expectNothingStarted();
  });

  it('refuses a course the student already owns', async () => {
    sell(course(NODE, 500, 'Node'));
    findOrders.mockReturnValue(query([{ courseId: NODE }]));
    const res = await checkout([{ courseId: NODE }]);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Node');
    expectNothingStarted();
  });
});

describe('large carts', () => {
  const cart = (size: number) => Array.from({ length: size }, (_, i) => ({ courseId: courseId(i + 1) }));

  it('accepts 100 courses and keeps the Stripe metadata small', async () => {
    sell(...cart(100).map((item) => course(item.courseId, 10.01)));
    expect((await checkout(cart(100))).status).toBe(200);
    expect(stripeRequest().line_items).toHaveLength(100);
    expect(pending()).toHaveLength(100);
    for (const value of Object.values(stripeRequest().metadata)) expect(String(value).length).toBeLessThanOrEqual(500);
  });

  it.each([101, 1000])('refuses %i courses before touching the database', async (size) => {
    expect((await checkout(cart(size))).status).toBe(400);
    expect(findCourses).not.toHaveBeenCalled();
    expectNothingStarted();
  });

  it.each([
    ['above the maximum Stripe takes', [600000, 600000]],
    ['above zero but below the minimum Stripe takes', [0.2, 0.2]],
  ])('refuses a total %s', async (_name, fees) => {
    sell(...fees.map((fee, i) => course(courseId(i + 1), fee)));
    expect((await checkout(cart(2))).status).toBe(400);
    expectNothingStarted();
  });
});

describe('pending orders', () => {
  beforeEach(() => sell(course(NODE, 500), course(REACT, 700)));
  const both = [{ courseId: NODE }, { courseId: REACT }];

  it('are saved before Stripe is called, and share one checkout id with the session', async () => {
    await checkout(both);
    expect(calls).toEqual(['orders', 'stripe', 'update']);
    const [checkoutId, ...rest] = [...new Set(pending().map((o) => o.checkoutId))];
    expect(checkoutId).toMatch(/^[0-9a-f-]{36}$/);
    expect(rest).toEqual([]);
    expect(stripeRequest().metadata).toEqual({ type: 'course_purchase', checkoutId });
    expect(createSession.mock.calls[0][1]).toEqual({ idempotencyKey: checkoutId });
    expect(updateOrders).toHaveBeenCalledWith({ checkoutId, status: 'pending' }, { sessionId: 'cs_test_1' });
  });

  it('satisfy the order schema before a Stripe session exists', async () => {
    await checkout(both);
    for (const order of pending()) expect(new Orders(order).validateSync()).toBeUndefined();
    const { checkoutId, status, ...withoutStatus } = pending()[0];
    expect(new Orders(withoutStatus).status).toBe('pending'); // never paid by default
  });

  it('no payment starts when they cannot be saved', async () => {
    insertOrders.mockRejectedValue(new Error('database down'));
    expect((await checkout(both)).status).toBe(500);
    expect(createSession).not.toHaveBeenCalled();
  });

  it('are marked failed when Stripe refuses, without leaking its error', async () => {
    createSession.mockRejectedValue(new Error('Invalid API Key provided: sk_test_***'));
    const res = await checkout(both);
    expect(res.status).toBe(502);
    expect(res.body.message).not.toContain('API Key');
    expect(updateOrders).toHaveBeenCalledWith({ checkoutId: pending()[0].checkoutId, status: 'pending' }, { status: 'failed', holdsCourse: false });
  });
});
