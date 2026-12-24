import http from 'http';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io, Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import AttemptCounter from '../../models/AttemptCounter';
import Session from '../../models/Session';
import { accountModel } from '../../services/accountService';
import { socketService } from '../../utils/socketService';
import { clearOutbox, nextEmail } from '../helpers/outbox';
import request from 'supertest';
import { browser, logIn, NEW_PASSWORD, newAccount, PASSWORD, post, refresh } from './helpers/account';
import { connect, disconnect } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', async (original) => ({
  ...await original<object>(), generalRateLimiter: (_req: any, _res: any, next: any) => next(),
}));

let server: http.Server;
let ioServer: Server;
const sockets: Socket[] = [];
beforeAll(async () => {
  await connect();
  app.set('trust proxy', 1);
  server = http.createServer();
  ioServer = new Server(server);
  socketService.init(ioServer);
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
});
afterAll(async () => {
  await new Promise<void>((done) => { ioServer.close(() => done()); });
  await disconnect();
});
beforeEach(async () => { clearOutbox(); await AttemptCounter.deleteMany({}); });
afterEach(() => { sockets.splice(0).forEach((socket) => socket.disconnect()); });

const socketOf = (token: string) => new Promise<Socket>((resolve, reject) => {
  const socket = io(`http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token } });
  sockets.push(socket);
  socket.on('connect', () => resolve(socket)).on('connect_error', reject);
});

describe('refresh tokens', () => {
  it('are replaced each time', async () => {
    const { email } = await newAccount('user');
    const me = await browser('user', email);
    const first = await refresh(me.cookie);
    const second = await refresh(first.cookie!);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(new Set([me.cookie, first.cookie, second.cookie]).size).toBe(3);
    me.token = second.token!;
    expect(await me.profile()).toBe(200);
  });

  it('are stored only as a hash', async () => {
    const { id, email } = await newAccount('user');
    const { cookie } = await browser('user', email);
    const [sessionId, secret] = cookie.split('.');
    const stored = await Session.findOne({ accountId: id }).lean();
    expect(stored!._id).toBe(sessionId);
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it('end the session for both sides when a replaced one is used again', async () => {
    const { id, email } = await newAccount('user');
    const victim = await browser('user', email);
    const copied = victim.cookie;
    const { cookie } = await refresh(victim.cookie);
    await Session.updateOne({ accountId: id }, { rotatedAt: new Date(Date.now() - 31_000) });

    expect((await refresh(copied)).status).toBe(401);
    expect((await refresh(cookie!)).status).toBe(401);
    expect(await victim.profile()).toBe(401);
  });

  it('keep two tabs logged in when both refresh at once, and make only one new token', async () => {
    const { email } = await newAccount('user');
    const me = await browser('user', email);
    const results = await Promise.all(Array.from({ length: 6 }, () => refresh(me.cookie)));
    expect(results.map(({ status }) => status)).toEqual(Array(6).fill(200));
    const cookies = results.flatMap(({ cookie }) => cookie ?? []);
    expect(cookies).toHaveLength(1);
    expect((await refresh(cookies[0])).status).toBe(200);
  });

  it('stop after seven days, however often they are replaced', async () => {
    const { id, email } = await newAccount('user');
    const me = await browser('user', email);
    const before = (await Session.findOne({ accountId: id }))!.expiresAt;
    const { cookie } = await refresh(me.cookie);
    expect((await Session.findOne({ accountId: id }))!.expiresAt).toEqual(before);
    await Session.updateOne({ accountId: id }, { expiresAt: new Date(Date.now() - 1) });
    expect((await refresh(cookie!)).status).toBe(401);
  });

  it.each(['', 'x', 'a.b.c', '.x', 'x.', 'j%3A%7B%22%24ne%22%3A1%7D'])('refuse the cookie %j', async (cookie) => {
    expect((await refresh(cookie)).status).toBe(401);
  });

  it('come in a cookie that scripts and other sites cannot use', async () => {
    const { email } = await newAccount('admin');
    const cookie = String((await logIn('admin', email)).headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
  });
});

describe.each(['user', 'instructor', 'admin'] as const)('%s', (role) => {
  it('logout ends this session at once and leaves the other device alone', async () => {
    const { email } = await newAccount(role);
    const [here, there] = [await browser(role, email), await browser(role, email)];
    const [hereSocket, thereSocket] = [await socketOf(here.token), await socketOf(there.token)];
    const closed = new Promise((done) => { hereSocket.once('disconnect', done); });

    expect((await here.post('/logout')).status).toBe(200);
    await closed;
    expect(await here.profile()).toBe(401);
    expect((await refresh(here.cookie)).status).toBe(401);
    expect(await there.profile()).toBe(200);
    expect(thereSocket.connected).toBe(true);
  });

  it('a password change needs the current password and ends the other sessions', async () => {
    const { email } = await newAccount(role);
    const [here, there] = [await browser(role, email), await browser(role, email)];
    expect((await here.changePassword('wrong', NEW_PASSWORD)).status).toBe(400);
    expect((await here.changePassword(PASSWORD, 'weak')).status).toBe(400);
    expect(await there.profile()).toBe(200);

    expect((await here.changePassword(PASSWORD, NEW_PASSWORD)).status).toBe(200);
    expect(await here.profile()).toBe(200);
    expect(await there.profile()).toBe(401);
    expect((await refresh(there.cookie)).status).toBe(401);
    expect((await logIn(role, email)).status).toBe(401);
    await nextEmail(email, /was changed/);
  });
});

it('a stolen session cannot guess the current password without limit', async () => {
  const { email } = await newAccount('admin');
  const me = await browser('admin', email);
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await me.changePassword('wrong', NEW_PASSWORD)).status);
  expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
});

it.each([['user', 'users'], ['instructor', 'instructors']] as const)('blocking a %s ends all sessions, also after unblocking', async (role, path) => {
  const { id, email } = await newAccount(role);
  const admin = await browser('admin', (await newAccount('admin')).email);
  const target = await browser(role, email);
  const setBlocked = (isBlocked: boolean) => request(app).patch(`/api/admin/${path}/${id}`).set(admin.auth).send({ isBlocked });

  expect((await setBlocked(true)).status).toBe(200);
  expect(await target.profile()).toBe(401);
  expect((await refresh(target.cookie)).status).toBe(401);
  expect((await logIn(role, email)).status).toBe(403);
  await setBlocked(false);
  expect(await target.profile()).toBe(401);
  expect((await logIn(role, email)).status).toBe(200);
});

it('a session that slipped past a block is still refused', async () => {
  const { id, email } = await newAccount('user');
  const me = await browser('user', email);
  await accountModel('user').updateOne({ _id: id }, { isBlocked: true });
  expect(await me.profile()).toBe(403);
  expect((await refresh(me.cookie)).status).toBe(403);
});

it('refuses a request with a refresh token in the body, as the old endpoint accepted', async () => {
  const { email } = await newAccount('user');
  const me = await browser('user', email);
  expect((await post('/api/refresh-token', { refreshToken: me.cookie })).status).toBe(401);
});
