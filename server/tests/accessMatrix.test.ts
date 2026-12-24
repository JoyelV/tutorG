import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { v2 as cloudinary } from 'cloudinary';
import { PassThrough } from 'stream';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import adminRoutes from '../routes/adminRoutes';
import instructorRoutes from '../routes/instructorRoutes';
import Session from '../models/Session';
import userRoutes from '../routes/userRoutes';
import { testEnv } from './helpers/testEnv';
import { as, bearer, ids, mockAccounts, sessionOf } from './helpers/accounts';

// Hundreds of requests from one address would otherwise be answered with 429.
vi.mock('../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Endpoint { method: Method; path: string }

/** Every route the router really has, so a route added later is covered without editing this file. */
const endpoints = (router: Router, prefix: string): Endpoint[] =>
  (router as any).stack
    .filter((layer: any) => layer.route)
    .flatMap((layer: any) =>
      Object.keys(layer.route.methods).map((method) => ({ method: method as Method, path: prefix + layer.route.path })));

const key = ({ method, path }: Endpoint) => `${method.toUpperCase()} ${path}`;
const call = ({ method, path }: Endpoint, headers: Record<string, string> = {}) =>
  request(app)[method](path.replace(/:\w+/g, 'f'.repeat(24))).set(headers).send(method === 'get' ? undefined : {});

const admin = endpoints(adminRoutes, '/api/admin');
const instructor = endpoints(instructorRoutes, '/api/instructor');
const user = endpoints(userRoutes, '/api/user');

/** Anything not listed here must refuse anonymous callers. Adding to this list is a security decision. */
const PUBLIC = new Set([
  'POST /api/admin/login', 'POST /api/admin/forgot-password', 'POST /api/admin/reset-password',
  'POST /api/instructor/login', 'POST /api/instructor/forgot-password', 'POST /api/instructor/reset-password',
  'GET /api/instructor/categories',
  'POST /api/user/register', 'POST /api/user/verify-registerotp', 'POST /api/user/login', 'POST /api/user/google-login',
  'POST /api/user/forgot-password', 'POST /api/user/reset-password',
  'GET /api/user/top-tutors', 'GET /api/user/stats', 'GET /api/user/instructors/:instructorId',
  'GET /api/user/course-instructors/:instructorId', 'GET /api/user/instructor-feedback/:instructorId',
  'GET /api/user/courses', 'GET /api/user/related/:courseId', 'GET /api/user/courses/recent', 'GET /api/user/categories',
  'GET /api/user/courses/:courseId', 'GET /api/user/view-lessons/:courseId', 'GET /api/user/feedbacks/:courseId',
  'GET /api/user/instructorData/:instructorId',
  // Certificate verification is public by design: anyone (e.g. an employer) can confirm a
  // certificate from its id, and the response exposes no email or other private data.
  'GET /api/user/certificates/verify/:certificateId',
]);
const isProtected = (endpoint: Endpoint) => !PUBLIC.has(key(endpoint));

/** Protected routes that more than one role may call. */
const SHARED = new Set([
  'POST /api/user/logout', 'POST /api/instructor/logout', 'GET /api/user/notifications', 'GET /api/user/video-call/token',
]);
const isSingleRole = (endpoint: Endpoint) => isProtected(endpoint) && !SHARED.has(key(endpoint));

const named = (list: Endpoint[]) => list.map((endpoint) => [key(endpoint), endpoint] as const);

beforeEach(() => { mockAccounts(); });

describe('anonymous callers', () => {
  it('finds the routes it is meant to check', () => {
    const known = new Set([...admin, ...instructor, ...user].map(key));
    expect([...PUBLIC, ...SHARED].filter((entry) => !known.has(entry))).toEqual([]);
    expect(known.size).toBeGreaterThan(90);
  });

  it.each(named([...admin, ...instructor, ...user].filter(isProtected)))('%s needs a login', async (_name, endpoint) => {
    expect((await call(endpoint)).status).toBe(401);
  });
});

describe('role checks', () => {
  it.each(named(admin.filter(isProtected)))('%s refuses students and instructors', async (_name, endpoint) => {
    expect((await call(endpoint, as.student())).status).toBe(403);
    expect((await call(endpoint, as.tutor())).status).toBe(403);
  });

  it.each(named(instructor.filter(isSingleRole)))('%s refuses students and admins', async (_name, endpoint) => {
    expect((await call(endpoint, as.student())).status).toBe(403);
    expect((await call(endpoint, as.admin())).status).toBe(403);
  });

  it.each(named(user.filter(isSingleRole)))('%s refuses instructors and admins', async (_name, endpoint) => {
    expect((await call(endpoint, as.tutor())).status).toBe(403);
    expect((await call(endpoint, as.admin())).status).toBe(403);
  });

  it('lets each role read its own profile', async () => {
    expect((await request(app).get('/api/admin/profile').set(as.admin())).status).toBe(200);
    expect((await request(app).get('/api/instructor/profile').set(as.tutor())).status).toBe(200);
    expect((await request(app).get('/api/user/profile').set(as.student())).status).toBe(200);
  });
});

describe('the session in the database says who is calling', () => {
  const signed = (claims: object, secret = testEnv.JWT_SECRET, algorithm: jwt.Algorithm = 'HS256') =>
    ({ Authorization: `Bearer ${jwt.sign(claims, secret, { algorithm, expiresIn: '15m' })}` });
  const session = `session-${ids.student}`;
  const profile = (headers: Record<string, string>, role = 'user') => request(app).get(`/api/${role}/profile`).set(headers);

  it('ignores a role or an id inside the token', async () => {
    expect((await profile(signed({ sid: session, id: ids.admin, role: 'admin' }), 'admin')).status).toBe(403);
  });

  it('refuses tokens from before sessions existed, and other tokens without one', async () => {
    for (const claims of [{ id: ids.student, role: 'user' }, { email: 'student@example.test' }, { sid: { $ne: null } }, { sid: 'unknown' }]) {
      expect((await profile(signed(claims))).status).toBe(401);
    }
  });

  it('refuses a token signed with another secret or algorithm, or with none', async () => {
    expect((await profile(signed({ sid: session }, 'another-secret'))).status).toBe(401);
    expect((await profile(signed({ sid: session }, testEnv.JWT_SECRET, 'HS512'))).status).toBe(401);
    expect((await profile(signed({ sid: session }, '', 'none'))).status).toBe(401);
  });

  it('refuses a session that has expired but is not yet deleted', async () => {
    vi.spyOn(Session, 'findById').mockResolvedValue({ ...sessionOf(ids.student, 'user'), expiresAt: new Date(Date.now() - 1) } as any);
    expect((await profile(as.student())).status).toBe(401);
  });

  it('refuses a deleted account whose token is still valid', async () => {
    expect((await request(app).get('/api/user/profile').set(bearer('9'.repeat(24)))).status).toBe(401);
  });

  it('refuses a blocked account whose token is still valid', async () => {
    const { users, instructors } = mockAccounts();
    users.get(ids.student).isBlocked = true;
    instructors.get(ids.tutor).isBlocked = true;
    expect((await request(app).get('/api/user/profile').set(as.student())).status).toBe(403);
    expect((await request(app).get('/api/instructor/profile').set(as.tutor())).status).toBe(403);
  });
});

describe('uploads', () => {
  it.each([
    ['put', '/api/user/profile/image'], ['put', '/api/instructor/profile/image'],
    ['put', '/api/admin/profile/image'], ['post', '/api/admin/add-tutor'],
  ] as const)('%s %s stores nothing for an anonymous caller', async (method, path) => {
    const upload = vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((_options: any, done: any) => {
      const sink = new PassThrough();
      sink.resume().on('end', () => done(new Error('no network in tests')));
      return sink;
    }) as any);

    const res = await request(app)[method](path).attach('image', Buffer.from('fake'), 'a.png');

    expect(upload).not.toHaveBeenCalled();
    expect(res.status).toBe(401);
  });
});
