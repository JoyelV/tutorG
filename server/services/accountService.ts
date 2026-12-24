import jwt from 'jsonwebtoken';
import { Model } from 'mongoose';
import Admin from '../models/Admin';
import Instructor from '../models/Instructor';
import Session from '../models/Session';
import User from '../models/User';
import { AppError } from '../utils/AppError';
import { sha256 } from '../utils/secrets';

export type Role = 'user' | 'instructor' | 'admin';

export interface Account {
  id: string;
  role: Role;
  username: string;
  sessionId: string;
}

/** Each role lives in its own collection. */
const MODELS: Record<Role, Model<any>> = { user: User, instructor: Instructor, admin: Admin };
export const accountModel = (role: Role): Model<any> => MODELS[role];

const PREVIOUS_SECRET_WORKS_FOR = 30_000;

const loggedOut = () => new AppError(401, 'Your session has ended. Please log in again.');

/** A session says who logged in. Whether that account may still do so is read again on every use. */
export const accountOfSession = async (
  session: { _id: string; accountId: unknown; role: Role; expiresAt: Date } | null,
): Promise<Account> => {
  if (!session || session.expiresAt <= new Date()) throw loggedOut();
  const id = String(session.accountId);
  const record = await accountModel(session.role).findById(id);
  if (!record) throw loggedOut();
  if (record.isBlocked) throw new AppError(403, 'User is blocked');
  return { id, role: session.role, username: record.username, sessionId: session._id };
};

/** The token holds only a session id. Who that is, and their role, comes from the database. */
export const signAccessToken = (sessionId: string): string =>
  jwt.sign({ sid: sessionId }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '15m' });

export const accountFromAccessToken = async (token: string): Promise<Account> => {
  let sessionId: unknown;
  try {
    sessionId = (jwt.verify(token, process.env.JWT_SECRET!, { algorithms: ['HS256'] }) as jwt.JwtPayload).sid;
  } catch {
    throw loggedOut(); // the caller learns nothing about why
  }
  return accountOfSession(typeof sessionId === 'string' ? await Session.findById(sessionId) : null);
};

/** A refresh token is `<session id>.<secret>`. */
export const parseRefreshToken = (token: unknown): { sessionId: string; hash: string } => {
  const [sessionId, secret, ...rest] = typeof token === 'string' ? token.split('.') : [];
  if (!sessionId || !secret || rest.length > 0) throw loggedOut();
  return { sessionId, hash: sha256(secret) };
};

/** Matches a session that was refreshed with this secret a moment ago. */
export const justReplaced = (hash: string) =>
  ({ previousHash: hash, rotatedAt: { $gt: new Date(Date.now() - PREVIOUS_SECRET_WORKS_FOR) } });

/** Identifies the owner of a refresh token without replacing it. For sockets, which cannot set a cookie. */
export const accountFromRefreshToken = async (token: unknown): Promise<Account> => {
  const { sessionId, hash } = parseRefreshToken(token);
  return accountOfSession(await Session.findOne({ _id: sessionId, $or: [{ refreshHash: hash }, justReplaced(hash)] }));
};
