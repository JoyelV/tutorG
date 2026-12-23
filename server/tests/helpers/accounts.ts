import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { vi } from 'vitest';
import Admin from '../../models/Admin';
import Instructor from '../../models/Instructor';
import User from '../../models/User';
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

  return { users, instructors, admins };
};

export const accessToken = (id: string, role?: string) => jwt.sign({ id, role }, testEnv.JWT_SECRET, { expiresIn: '15m' });
export const refreshToken = (id: string, role?: string) => jwt.sign({ id, role }, testEnv.JWT_REFRESH_SECRET, { expiresIn: '7d' });

export const bearer = (id: string, role?: string) => ({ Authorization: `Bearer ${accessToken(id, role)}` });

export const as = {
  student: () => bearer(ids.student, 'user'),
  otherStudent: () => bearer(ids.otherStudent, 'user'),
  tutor: () => bearer(ids.tutor, 'instructor'),
  otherTutor: () => bearer(ids.otherTutor, 'instructor'),
  admin: () => bearer(ids.admin, 'admin'),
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
