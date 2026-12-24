import { OAuth2Client } from 'google-auth-library';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import AttemptCounter from '../../models/AttemptCounter';
import EmailToken from '../../models/EmailToken';
import PendingRegistration from '../../models/PendingRegistration';
import User from '../../models/User';
import { accountModel, Role } from '../../services/accountService';
import { clearOutbox, codeIn, emailsTo, linkToken, nextEmail } from '../helpers/outbox';
import { browser, logIn, NEW_PASSWORD, newAccount, PASSWORD, post } from './helpers/account';
import { connect, disconnect, newId } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', async (original) => ({
  ...await original<object>(), generalRateLimiter: (_req: any, _res: any, next: any) => next(),
}));

beforeAll(async () => { await connect(); app.set('trust proxy', 1); });
afterAll(disconnect);
beforeEach(async () => { clearOutbox(); await AttemptCounter.deleteMany({}); });

const newAddress = () => `new-${newId()}@example.test`;
const emailOf = async (role: Role, id: string) => (await accountModel(role).findById(id)).email;

describe('changing the email address', () => {
  const setUp = async (role: Role = 'user') => {
    const account = await newAccount(role);
    return { ...account, me: await browser(role, account.email), newEmail: newAddress() };
  };
  type Me = Awaited<ReturnType<typeof browser>>;
  const ask = (me: Me, newEmail: string, currentPassword = PASSWORD) => me.post('/profile/email', { newEmail, currentPassword });
  const confirm = (me: Me, token: string) => me.post('/profile/email/confirm', { token });

  it.each(['user', 'instructor', 'admin'] as const)('%s: only the link in the new inbox makes it the login address', async (role) => {
    const { id, email, me, newEmail } = await setUp(role);
    const other = await browser(role, email);
    expect((await ask(me, newEmail)).status).toBe(200);
    const link = await nextEmail(newEmail, /confirm/i);
    const notice = await nextEmail(email, /about to change/);
    expect(notice.text).not.toContain(linkToken(link));

    expect(await emailOf(role, id)).toBe(email);
    expect((await logIn(role, newEmail)).status).toBe(401);

    expect((await confirm(me, linkToken(link))).body.data).toEqual({ email: newEmail });
    expect((await logIn(role, email)).status).toBe(401);
    expect((await logIn(role, newEmail)).status).toBe(200);
    await nextEmail(email, /was changed/);
    expect([await me.profile(), await other.profile()]).toEqual([200, 401]);
    expect((await confirm(me, linkToken(link))).status).toBe(400);
  });

  it.each(['user', 'instructor', 'admin'] as const)('%s: the profile form cannot change it', async (role) => {
    const { id, email, me } = await setUp(role);
    const res = await request(app).put(`/api/${role}/profile`).set(me.auth).send({ username: 'renamed', email: 'attacker@example.test' });
    expect(res.status).toBe(200);
    expect(await accountModel(role).findById(id)).toMatchObject({ username: 'renamed', email });
  });

  it('needs the current password', async () => {
    const { me, newEmail, email } = await setUp();
    expect((await ask(me, newEmail, 'wrong')).status).toBe(400);
    expect([...emailsTo(newEmail), ...emailsTo(email)]).toHaveLength(0);
  });

  it('refuses the link in another account, so a mistyped address gains nothing', async () => {
    const { id, email, me, newEmail } = await setUp();
    const stranger = await browser('user', (await newAccount('user')).email);
    await ask(me, newEmail);
    const token = linkToken(await nextEmail(newEmail, /confirm/i));
    expect((await confirm(stranger, token)).status).toBe(400);
    expect((await post('/api/user/profile/email/confirm', { token })).status).toBe(401);
    expect((await post('/api/user/reset-password', { token, newPassword: NEW_PASSWORD })).status).toBe(400);
    expect(await emailOf('user', id)).toBe(email);
  });

  it('refuses an expired link', async () => {
    const { id, email, me, newEmail } = await setUp();
    await ask(me, newEmail);
    const token = linkToken(await nextEmail(newEmail, /confirm/i));
    await EmailToken.updateOne({ accountId: id }, { expiresAt: new Date(Date.now() - 1) });
    expect((await confirm(me, token)).status).toBe(400);
    expect(await emailOf('user', id)).toBe(email);
  });

  it('keeps only the latest request, and a password change cancels it', async () => {
    const { me, newEmail } = await setUp();
    const second = newAddress();
    await ask(me, newEmail);
    const first = linkToken(await nextEmail(newEmail, /confirm/i));
    await ask(me, second);
    const latest = linkToken(await nextEmail(second, /confirm/i));
    expect((await confirm(me, first)).status).toBe(400);
    await me.changePassword(PASSWORD, NEW_PASSWORD);
    expect((await confirm(me, latest)).status).toBe(400);
  });

  it('gives the same answer for an address that is taken, and sends nothing there', async () => {
    const { me, newEmail } = await setUp();
    const taken = await newAccount('user');
    const [free, used] = [await ask(me, newEmail), await ask(me, taken.email.toUpperCase())];
    expect([free.status, free.body]).toEqual([used.status, used.body]);
    expect(emailsTo(taken.email)).toHaveLength(0);
  });

  it('lets one of two accounts have an address that both have confirmed', async () => {
    const [a, b] = [await setUp(), await setUp()];
    await ask(a.me, a.newEmail);
    const tokenA = linkToken(await nextEmail(a.newEmail, /confirm/i));
    await ask(b.me, a.newEmail);
    const tokenB = linkToken(await nextEmail(a.newEmail, /confirm/i, 2));
    const results = await Promise.all([confirm(a.me, tokenA), confirm(b.me, tokenB)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await User.countDocuments({ email: a.newEmail })).toBe(1);
  });

  it('is done once when the link is opened five times at once', async () => {
    const { me, newEmail } = await setUp();
    await ask(me, newEmail);
    const token = linkToken(await nextEmail(newEmail, /confirm/i));
    const results = await Promise.all(Array.from({ length: 5 }, () => confirm(me, token)));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 400, 400, 400, 400]);
  });

  it('a reset link sent to the old address stops working', async () => {
    const { email, me, newEmail } = await setUp();
    await post('/api/user/forgot-password', { email });
    const reset = linkToken(await nextEmail(email, /reset/i));
    await ask(me, newEmail);
    await confirm(me, linkToken(await nextEmail(newEmail, /confirm/i)));
    expect((await post('/api/user/reset-password', { token: reset, newPassword: NEW_PASSWORD })).status).toBe(400);
  });
});

describe('registration', () => {
  const start = (email: string, password = PASSWORD) => post('/api/user/register', { username: 'New Student', email, password });
  const finish = (registrationId: string, otp: string) => post('/api/user/verify-registerotp', { registrationId, otp });
  const begin = async (email = newAddress(), password = PASSWORD, count = 1) => {
    const { registrationId } = (await start(email, password)).body.data;
    return { email, registrationId, code: codeIn(await nextEmail(email, /verification code/, count)) };
  };
  const other = (code: string) => (code === '00000000' ? '00000001' : '00000000');

  it('creates the account once the code is entered, and only once', async () => {
    const { email, registrationId, code } = await begin(` ${newAddress().toUpperCase()}`.trim().toLowerCase());
    expect((await logIn('user', email)).status).toBe(401);
    const results = await Promise.all(Array.from({ length: 4 }, () => finish(registrationId, code)));
    expect(results.map(({ status }) => status).sort()).toEqual([201, 400, 400, 400]);
    expect((await logIn('user', email)).status).toBe(200);
  });

  it('allows five guesses, also when they arrive at once', async () => {
    const { registrationId, code } = await begin();
    const guesses = await Promise.all(Array.from({ length: 5 }, () => finish(registrationId, other(code))));
    expect(guesses.map(({ status }) => status)).toEqual(Array(5).fill(400));
    expect((await finish(registrationId, code)).status).toBe(400);
  });

  it('refuses an expired code', async () => {
    const { email, registrationId, code } = await begin();
    await PendingRegistration.updateOne({ email }, { expiresAt: new Date(Date.now() - 1) });
    expect((await finish(registrationId, code)).status).toBe(400);
  });

  it('never confirms the password of someone else who registered the same address', async () => {
    const owner = await begin();
    const attacker = await begin(owner.email, 'Attacker#Horse9', 2);
    // The owner types the newest code from the inbox into their own browser.
    expect((await finish(owner.registrationId, attacker.code)).status).toBe(400);
    expect((await finish(owner.registrationId, owner.code)).status).toBe(201);
    expect((await finish(attacker.registrationId, attacker.code)).status).toBe(400);
    expect((await logIn('user', owner.email, 'Attacker#Horse9')).status).toBe(401);
    expect((await logIn('user', owner.email)).status).toBe(200);
  });

  it('stores neither the password nor the code', async () => {
    const { email, code, registrationId } = await begin();
    const stored = JSON.stringify(await PendingRegistration.findOne({ email }).lean());
    for (const secret of [PASSWORD, code, registrationId]) expect(stored).not.toContain(secret);
  });

  it('does not reveal that an address already has an account', async () => {
    const { id, email } = await newAccount('user');
    const [used, free] = [await start(email), await start(newAddress())];
    expect([used.status, used.body.message, Object.keys(used.body.data)]).toEqual([free.status, free.body.message, Object.keys(free.body.data)]);
    expect((await nextEmail(email, /already have/)).text).not.toMatch(/\d{8}/);
    expect(await User.countDocuments({ email })).toBe(1);
    expect(await emailOf('user', id)).toBe(email);
  });
});

describe('Google login', () => {
  const signIn = (payload: object | null) => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'test-client');
    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation((async () => ({ getPayload: () => payload })) as any);
    return post('/api/user/google-login', { token: 'google-token' });
  };

  it('opens the account of an address that Google has verified, and creates it at first', async () => {
    const email = newAddress();
    const first = await signIn({ email, email_verified: true, name: 'Student' });
    const second = await signIn({ email, email_verified: true, name: 'Student' });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.data.user.id).toBe(first.body.data.user.id);
  });

  it('refuses an address that Google has not verified', async () => {
    const { email } = await newAccount('user');
    expect((await signIn({ email, email_verified: false, name: 'Attacker' })).status).toBe(401);
    expect((await signIn({ email, name: 'Attacker' })).status).toBe(401);
  });

  it('refuses a blocked account', async () => {
    const { email } = await newAccount('user', { isBlocked: true });
    expect((await signIn({ email, email_verified: true, name: 'Student' })).status).toBe(403);
  });
});
