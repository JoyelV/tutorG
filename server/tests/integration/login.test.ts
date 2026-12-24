import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import AttemptCounter from '../../models/AttemptCounter';
import { clearOutbox, linkToken, nextEmail } from '../helpers/outbox';
import { logIn, NEW_PASSWORD, newAccount, PASSWORD, post } from './helpers/account';
import { connect, disconnect } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', async (original) => ({
  ...await original<object>(), generalRateLimiter: (_req: any, _res: any, next: any) => next(),
}));

beforeAll(async () => { await connect(); app.set('trust proxy', 1); });
afterAll(disconnect);
beforeEach(async () => { clearOutbox(); await AttemptCounter.deleteMany({}); });

const statuses = (responses: { status: number }[]) => responses.map(({ status }) => status);
const inTurn = async (count: number, attempt: (i: number) => PromiseLike<{ status: number }>) => {
  const results = [];
  for (let i = 0; i < count; i++) results.push((await attempt(i)).status);
  return results;
};

describe.each(['admin', 'instructor', 'user'] as const)('%s login', (role) => {
  it('allows five wrong passwords, then refuses even the right one', async () => {
    const { email } = await newAccount(role);
    expect(await inTurn(6, () => logIn(role, email, 'wrong'))).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await logIn(role, email)).status).toBe(429);
  });

  it('gives the same answer for a wrong password and an unknown address, and limits both', async () => {
    const { email } = await newAccount(role);
    const [wrong, unknown] = [await logIn(role, email, 'wrong'), await logIn(role, 'nobody@example.test', 'wrong')];
    expect([wrong.status, wrong.body]).toEqual([unknown.status, unknown.body]);
    expect(await inTurn(5, () => logIn(role, 'nobody@example.test', 'wrong'))).toEqual([401, 401, 401, 401, 429]);
  });
});

describe('admin login limits', () => {
  it('count one account together from every address and in every spelling', async () => {
    const { email } = await newAccount('admin');
    const spellings = [email, email.toUpperCase(), ` ${email}`, `${email} `, email.replace('example', 'EXAMPLE')];
    expect(await inTurn(5, (i) => logIn('admin', spellings[i], 'wrong', `198.51.100.${i}`))).toEqual(Array(5).fill(401));
    expect((await logIn('admin', email, PASSWORD, '198.51.100.99')).status).toBe(429);
  });

  it('cannot be avoided with extra fields or a query string', async () => {
    const { email } = await newAccount('admin');
    const attempt = (i: number) => post(`/api/admin/login?attempt=${i}`, { email, password: 'wrong', role: `r${i}`, ip: `${i}`, nonce: i });
    expect(await inTurn(6, attempt)).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('refuse lists and operators before they reach the database', async () => {
    for (const email of [['a@example.test', 'b@example.test'], { $ne: null }, null, 5]) {
      expect((await post('/api/admin/login', { email, password: 'x' })).status).toBe(400);
    }
    expect((await post('/api/admin/login', { email: 'a@example.test', password: { $ne: null } })).status).toBe(400);
  });

  it('hold when thirty guesses arrive at once', async () => {
    const { email } = await newAccount('admin');
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => logIn('admin', email, 'wrong', `198.51.100.${i}`)));
    expect(statuses(results).filter((status) => status === 401)).toHaveLength(5);
    expect(statuses(results).filter((status) => status === 429)).toHaveLength(25);
  });

  it('stop one address that tries many accounts', async () => {
    expect(await inTurn(21, (i) => logIn('admin', `admin${i}@example.test`, 'wrong'))).toEqual([...Array(20).fill(401), 429]);
    expect((await logIn('admin', 'other@example.test', 'wrong', '198.51.100.7')).status).toBe(401);
  });

  it('are not reset by logging in to an account of one\'s own', async () => {
    const [mine, target] = [await newAccount('admin'), await newAccount('admin')];
    const results = await inTurn(6, async (i) => {
      expect((await logIn('admin', mine.email)).status).toBe(200);
      return logIn('admin', target.email, 'wrong', i % 2 ? '198.51.100.1' : undefined);
    });
    expect(results).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('do not let one address escape by inventing proxies', async () => {
    // Only the last hop is ours. What stands before it was written by the caller.
    expect(await inTurn(21, (i) => logIn('admin', `admin${i}@example.test`, 'wrong', `10.0.0.${i}, 203.0.113.50`)))
      .toEqual([...Array(20).fill(401), 429]);
  });

  it('ignore X-Forwarded-For when no proxy is configured', async () => {
    app.set('trust proxy', 0);
    try {
      expect(await inTurn(21, (i) => logIn('admin', `admin${i}@example.test`, 'wrong', `198.51.100.${i}`)))
        .toEqual([...Array(20).fill(401), 429]);
    } finally {
      app.set('trust proxy', 1);
    }
  });

  it('count a range of IPv6 addresses as one visitor', async () => {
    expect(await inTurn(21, (i) => logIn('admin', `admin${i}@example.test`, 'wrong', `2001:db8:1:1::${i + 1}`)))
      .toEqual([...Array(20).fill(401), 429]);
  });

  it('end after fifteen minutes', async () => {
    const { email } = await newAccount('admin');
    await inTurn(6, () => logIn('admin', email, 'wrong'));
    const [counter] = await AttemptCounter.find({ count: 6 }).sort({ expiresAt: 1 });
    const minutes = (counter.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    await AttemptCounter.updateMany({}, { expiresAt: new Date(Date.now() - 1) });
    expect((await logIn('admin', email)).status).toBe(200);
  });

  it('are lifted for the owner by a password reset', async () => {
    const { email } = await newAccount('admin');
    await inTurn(6, () => logIn('admin', email, 'wrong'));
    await post('/api/admin/forgot-password', { email });
    const token = linkToken(await nextEmail(email, /reset/i));
    expect((await post('/api/admin/reset-password', { token, newPassword: NEW_PASSWORD })).status).toBe(200);
    expect((await logIn('admin', email, NEW_PASSWORD)).status).toBe(200);
  });

  it('store no email address', async () => {
    const { email } = await newAccount('admin');
    await logIn('admin', email, 'wrong');
    expect(JSON.stringify(await AttemptCounter.find().lean())).not.toContain(email);
  });
});

it('tells only someone who knows the password that an account is blocked', async () => {
  const { email } = await newAccount('user', { isBlocked: true });
  expect((await logIn('user', email, 'wrong')).status).toBe(401);
  expect((await logIn('user', email)).status).toBe(403);
});

it('spends as long on an unknown address as on a wrong password', async () => {
  const bcrypt = (await import('bcrypt')).default;
  const compare = vi.spyOn(bcrypt, 'compare');
  await logIn('user', 'nobody@example.test', 'wrong');
  expect(compare).toHaveBeenCalledOnce();
  expect(compare.mock.calls[0][1]).toMatch(/^\$2b\$10\$/); // the cost used for real passwords
});
