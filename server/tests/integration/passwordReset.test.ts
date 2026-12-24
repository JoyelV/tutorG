import bcrypt from 'bcrypt';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import AttemptCounter from '../../models/AttemptCounter';
import EmailToken from '../../models/EmailToken';
import Session from '../../models/Session';
import { accountModel, Role } from '../../services/accountService';
import { logger } from '../../utils/logger';
import { clearOutbox, emailsTo, linkToken, nextEmail } from '../helpers/outbox';
import { browser, logIn, NEW_PASSWORD, newAccount, post } from './helpers/account';
import { connect, disconnect } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', async (original) => ({
  ...await original<object>(), generalRateLimiter: (_req: any, _res: any, next: any) => next(),
}));

beforeAll(async () => { await connect(); app.set('trust proxy', 1); });
afterAll(disconnect);
beforeEach(async () => { clearOutbox(); await AttemptCounter.deleteMany({}); });

const ask = (role: Role, email: string, from?: string) => post(`/api/${role}/forgot-password`, { email }, {}, from);
const reset = (role: Role, token: string, newPassword = NEW_PASSWORD) => post(`/api/${role}/reset-password`, { token, newPassword });
const newLink = async (role: Role, email: string, count = 1) => {
  await ask(role, email);
  return linkToken(await nextEmail(email, /reset/i, count));
};

describe.each(['user', 'instructor', 'admin'] as const)('%s', (role) => {
  it('resets the password once with the emailed link', async () => {
    const { email } = await newAccount(role);
    const token = await newLink(role, email);
    expect((await reset(role, token)).status).toBe(200);
    expect((await logIn(role, email)).status).toBe(401);
    expect((await logIn(role, email, NEW_PASSWORD)).status).toBe(200);

    expect((await reset(role, token, 'Another#Horse3')).status).toBe(400);
    expect((await logIn(role, email, NEW_PASSWORD)).status).toBe(200);
  });

  it('gives the same answer whether or not the address has an account', async () => {
    const { email } = await newAccount(role);
    const blocked = await newAccount(role, { isBlocked: true });
    const [known, unknown, refused] = [await ask(role, email), await ask(role, 'nobody@example.test'), await ask(role, blocked.email)];
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    if (role !== 'admin') expect([known.status, known.body]).toEqual([refused.status, refused.body]);
    await nextEmail(email, /reset/i);
    expect(emailsTo('nobody@example.test')).toHaveLength(0);
    if (role !== 'admin') expect(emailsTo(blocked.email)).toHaveLength(0);
  });
});

it('answers before it looks for the account, so the time taken gives nothing away', async () => {
  const { email } = await newAccount('user');
  let release = () => undefined as void;
  const held = new Promise<void>((done) => { release = done; });
  const find = vi.spyOn(accountModel('user'), 'findOne').mockReturnValue(held.then(() => null) as any);
  expect((await ask('user', email)).status).toBe(200); // would hang if the answer waited
  expect(find).toHaveBeenCalled();
  release();
});

it('stores only a hash of the token, and writes no token to the logs', async () => {
  const { id, email } = await newAccount('user');
  const token = await newLink('user', email);
  await reset('user', 'a-wrong-token');
  const stored = await EmailToken.find({ accountId: id }).lean();
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain(token);
  expect((await reset('user', stored[0]._id)).status).toBe(400); // the hash is not a token
  await reset('user', token);
  const logged = JSON.stringify(Object.values(logger).flatMap((level: any) => level.mock?.calls ?? []));
  expect(logged).not.toContain(token);
  expect(logged).not.toContain(email);
});

it('makes tokens of 256 random bits that never repeat', async () => {
  const { email } = await newAccount('user');
  const tokens = new Set<string>();
  for (let i = 1; i <= 5; i++) tokens.add(await newLink('user', email, i));
  expect(tokens.size).toBe(5);
  for (const token of tokens) expect(Buffer.from(token, 'base64url')).toHaveLength(32);
});

it('refuses an expired token that the database has not deleted yet', async () => {
  const { id, email } = await newAccount('user');
  const token = await newLink('user', email);
  await EmailToken.updateOne({ accountId: id }, { expiresAt: new Date(Date.now() - 1) });
  expect((await reset('user', token)).status).toBe(400);
  expect((await logIn('user', email)).status).toBe(200);
});

it('refuses a token of another role, and operators in place of a token', async () => {
  const { email } = await newAccount('user');
  const token = await newLink('user', email);
  expect((await reset('admin', token)).status).toBe(400);
  expect((await reset('instructor', token)).status).toBe(400);
  expect((await reset('user', { $ne: '' } as any)).status).toBe(400);
  expect((await reset('user', token)).status).toBe(200);
});

it('lets one of ten simultaneous requests use a token', async () => {
  const { id, email } = await newAccount('user');
  const token = await newLink('user', email);
  const passwords = Array.from({ length: 10 }, (_, i) => `Parallel#Horse${i}`);
  const results = await Promise.all(passwords.map((password) => reset('user', token, password)));
  expect(results.map(({ status }) => status).sort()).toEqual([200, ...Array(9).fill(400)]);
  const winner = passwords[results.findIndex(({ status }) => status === 200)];
  const { password } = await accountModel('user').findById(id);
  expect(await bcrypt.compare(winner, password)).toBe(true);
});

it('ends every session and cancels the other links', async () => {
  const { email } = await newAccount('user');
  const [phone, laptop] = [await browser('user', email), await browser('user', email)];
  const first = await newLink('user', email);
  const second = await newLink('user', email, 2);
  expect((await reset('user', first)).status).toBe(200);
  expect([await phone.profile(), await laptop.profile()]).toEqual([401, 401]);
  expect((await reset('user', second)).status).toBe(400);
  await nextEmail(email, /was changed/);
});

it('keeps an earlier link working when someone else asks for more', async () => {
  const { email } = await newAccount('user');
  const mine = await newLink('user', email);
  for (let i = 0; i < 6; i++) await ask('user', email, '198.51.100.9');
  expect((await reset('user', mine)).status).toBe(200);
});

it('sends at most five emails an hour to one address, however it is written and wherever from', async () => {
  const { email } = await newAccount('user');
  const spellings = [email, email.toUpperCase(), ` ${email} `, email, email, email, email.toUpperCase()];
  const statuses = [];
  for (const [i, spelling] of spellings.entries()) statuses.push((await ask('user', spelling, `198.51.100.${i}`)).status);
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
  await nextEmail(email, /reset/i, 5);
  expect(emailsTo(email)).toHaveLength(5);
});

it('limits how many tokens one address can try', async () => {
  const statuses = [];
  for (let i = 0; i < 22; i++) statuses.push((await reset('user', `guess-${i}`)).status);
  expect(statuses).toEqual([...Array(20).fill(400), 429, 429]);
});

describe('a login with the old password that overlaps a reset leaves no session', () => {
  const setUp = async () => {
    // Already online, so that a login has nothing to change in the account except its counter.
    const { id, email } = await newAccount('user', { onlineStatus: true });
    return { id, email, token: await newLink('user', email) };
  };

  it('when the reset finishes after the password was checked', async () => {
    const { id, email, token } = await setUp();
    const compare = bcrypt.compare;
    vi.spyOn(bcrypt, 'compare').mockImplementationOnce((async (password: string, hash: string) => {
      const matches = await compare(password, hash);
      expect((await reset('user', token)).status).toBe(200);
      return matches;
    }) as any);
    expect((await logIn('user', email)).status).toBe(401);
    expect(await Session.countDocuments({ accountId: id })).toBe(0);
  });

  it('when the reset has deleted the sessions but not committed yet', async () => {
    const { id, email, token } = await setUp();
    const deleteMany = Session.deleteMany.bind(Session);
    let login: Promise<{ status: number }>;
    vi.spyOn(Session, 'deleteMany').mockImplementationOnce((async (...args: Parameters<typeof deleteMany>) => {
      const deleted = await deleteMany(...args);
      login = logIn('user', email).then((res) => res);
      await new Promise((done) => { setTimeout(done, 500); }); // time enough for a login that does not wait
      return deleted;
    }) as any);
    expect((await reset('user', token)).status).toBe(200);
    expect((await login!).status).toBe(401);
    expect(await Session.countDocuments({ accountId: id })).toBe(0);
  });
});
