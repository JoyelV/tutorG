import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import app from '../app';
import { ids, mockAccounts, refreshToken } from './helpers/accounts';
import { testEnv } from './helpers/testEnv';

let accounts: ReturnType<typeof mockAccounts>;
beforeEach(() => { accounts = mockAccounts(); });

const refresh = (token: string) => request(app).post('/api/refresh-token').set('Cookie', `refreshToken=${token}`);
const roleOf = (res: request.Response) => (jwt.verify(res.body.token, testEnv.JWT_SECRET) as any).role;

describe('POST /api/refresh-token', () => {
  it('keeps the role', async () => {
    expect(roleOf(await refresh(refreshToken(ids.tutor, 'instructor')))).toBe('instructor');
  });

  it('keeps students working whose Google login cookie predates the role claim', async () => {
    const res = await refresh(refreshToken(ids.student));
    expect(roleOf(res)).toBe('user');
    const profile = await request(app).get('/api/user/profile').set('Authorization', `Bearer ${res.body.token}`);
    expect(profile.status).toBe(200);
  });

  it('issues nothing to a blocked account, or for a role the account does not have', async () => {
    expect((await refresh(refreshToken(ids.student, 'admin'))).status).toBe(403);
    accounts.users.get(ids.student).isBlocked = true;
    expect((await refresh(refreshToken(ids.student, 'user'))).status).toBe(403);
  });
});
