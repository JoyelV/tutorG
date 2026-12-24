import bcrypt from 'bcrypt';
import request from 'supertest';
import app from '../../../app';
import { accountModel, Role } from '../../../services/accountService';
import { newId } from './database';

export const PASSWORD = 'Correct#Horse1';
export const NEW_PASSWORD = 'Different#Horse2';

const link = 'https://example.test';
// Cost 4: these tests hash often, and the cost is stored in the hash, so logins still work.
const hash = bcrypt.hash(PASSWORD, 4);

export const newAccount = async (role: Role, fields: object = {}) => {
  const id = newId();
  const email = `${id}@example.test`;
  await accountModel(role).create({
    _id: id, username: `${role} ${id}`, email, password: await hash,
    website: link, facebook: link, twitter: link, linkedin: link, instagram: link, github: link, ...fields,
  });
  return { id, email, role };
};

/** `from` is the address a proxy reports for the caller. Each is a different visitor. */
export const post = (path: string, body: object, headers: Record<string, string> = {}, from = '203.0.113.1') =>
  request(app).post(path).set('X-Forwarded-For', from).set(headers).send(body);

export const logIn = (role: Role, email: string, password = PASSWORD, from?: string) =>
  post(`/api/${role}/login`, { email, password }, {}, from);

const cookieOf = (res: request.Response) => /refreshToken=([^;]*)/.exec(String(res.headers['set-cookie']))?.[1];

/** A browser: it keeps the refresh cookie it was given last. */
export const browser = async (role: Role, email: string, password = PASSWORD) => {
  const res = await logIn(role, email, password);
  if (res.status !== 200) throw new Error(`Login failed: ${res.status}`);
  const me = {
    token: res.body.data.token as string,
    cookie: cookieOf(res)!,
    get auth() { return { Authorization: `Bearer ${me.token}` }; },
    profile: async () => (await request(app).get(`/api/${role}/profile`).set(me.auth)).status,
    post: (path: string, body: object = {}) => post(`/api/${role}${path}`, body, me.auth),
    changePassword: (currentPassword: string, newPassword: string) =>
      request(app).put(`/api/${role}/profile/password`).set(me.auth).send({ currentPassword, newPassword }),
  };
  return me;
};

export const refresh = async (cookie: string) => {
  const res = await post('/api/refresh-token', {}, { Cookie: `refreshToken=${cookie}` });
  return { status: res.status, token: res.body.token as string | undefined, cookie: cookieOf(res) };
};
