import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { vi } from 'vitest';
import Admin from '../../models/Admin';
import Instructor from '../../models/Instructor';
import Session from '../../models/Session';
import User from '../../models/User';
import { sha256 } from '../../utils/secrets';
import { testEnv } from './testEnv';

// There is no database in these tests. A query nobody mocked must fail at once rather
// than wait ten seconds for a connection.
mongoose.set('bufferCommands', false);

export const ids = {
  student: 'b'.repeat(24),
  otherStudent: 'c'.repeat(24),
  tutor: 'a'.repeat(24),
  otherTutor: 'd'.repeat(24),
  admin: 'e'.repeat(24),
};

export const PASSWORD_HASH = '$2b$10$synthetic.hash.for.tests.only';

export type Role = 'user' | 'instructor' | 'admin';

/** Every test account has one session, whose id follows from the account's id. */
export const sessionOf = (id: string, role: Role) => ({
  _id: `session-${id}`, accountId: new mongoose.Types.ObjectId(id), role, refreshHash: sha256('refresh-secret'),
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
});

/** Real documents, so that schema-level serialisation is exercised too. */
export const mockAccounts = () => {
  const person = (_id: string, username: string) => ({
    _id, username, email: `${username}@example.test`, password: PASSWORD_HASH,
  });
  const tutor = (_id: string, username: string) =>
    new Instructor({
      ...person(_id, username), currentBalance: 900, earnings: 1500, totalWithdrawals: 600,
      transactions: [{ date: new Date(), method: 'bank', status: 'done', amount: 600 }],
    } as any);

  const users = new Map<string, any>([
    [ids.student, new User(person(ids.student, 'student'))],
    [ids.otherStudent, new User(person(ids.otherStudent, 'other-student'))],
  ]);
  const instructors = new Map<string, any>([
    [ids.tutor, tutor(ids.tutor, 'tutor')],
    [ids.otherTutor, tutor(ids.otherTutor, 'other-tutor')],
  ]);
  const admins = new Map<string, any>([[ids.admin, new Admin(person(ids.admin, 'admin') as any)]]);

  const findIn = (accounts: Map<string, any>) => (id: any) => Promise.resolve(accounts.get(String(id)) ?? null);
  vi.spyOn(User, 'findById').mockImplementation(findIn(users) as any);
  vi.spyOn(Instructor, 'findById').mockImplementation(findIn(instructors) as any);
  vi.spyOn(Admin, 'findById').mockImplementation(findIn(admins) as any);

  const roleOf = (id: string): Role | undefined =>
    (users.has(id) ? 'user' : instructors.has(id) ? 'instructor' : admins.has(id) ? 'admin' : undefined);
  const findSession = (sessionId: string) => {
    const id = sessionId.replace('session-', '');
    const role = roleOf(id);
    return role ? sessionOf(id, role) : null;
  };
  vi.spyOn(Session, 'findById').mockImplementation(((sessionId: string) => Promise.resolve(findSession(sessionId))) as any);
  vi.spyOn(Session, 'findOne').mockImplementation((({ _id, $or }: any) => {
    const session = findSession(_id);
    return Promise.resolve(session?.refreshHash === $or[0].refreshHash ? session : null);
  }) as any);

  return { users, instructors, admins };
};

export const accessToken = (id: string) =>
  jwt.sign({ sid: `session-${id}` }, testEnv.JWT_SECRET, { expiresIn: '15m' });
export const refreshToken = (id: string) => `session-${id}.refresh-secret`;

export const bearer = (id: string) => ({ Authorization: `Bearer ${accessToken(id)}` });

export const as = {
  student: () => bearer(ids.student),
  otherStudent: () => bearer(ids.otherStudent),
  tutor: () => bearer(ids.tutor),
  otherTutor: () => bearer(ids.otherTutor),
  admin: () => bearer(ids.admin),
};

/** Stands in for a chainable Mongoose query that resolves to `value`. */
export const query = (value: unknown): any => {
  const chain: any = {
    exec: () => Promise.resolve(value),
    then: (resolve: any, reject: any) => Promise.resolve(value).then(resolve, reject),
  };
  for (const method of ['lean', 'populate', 'sort', 'skip', 'limit', 'select', 'session']) chain[method] = () => chain;
  return chain;
};
