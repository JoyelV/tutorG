import jwt, { JwtPayload } from 'jsonwebtoken';
import { isValidObjectId } from 'mongoose';
import Admin from '../models/Admin';
import Instructor from '../models/Instructor';
import User from '../models/User';
import { AppError } from '../utils/AppError';

export type Role = 'user' | 'instructor' | 'admin';

export interface Account {
  id: string;
  role: Role;
  username: string;
}

interface AccountRecord {
  username: string;
  isBlocked?: boolean;
}

/** Each role lives in its own collection, so the collection, not the claim, proves the role. */
const findAccount = async (role: unknown, id: string): Promise<AccountRecord | null> => {
  switch (role) {
    case 'user': return User.findById(id);
    case 'instructor': return Instructor.findById(id);
    case 'admin': return Admin.findById(id);
    default: return null;
  }
};

const verify = (token: string, secret: string): JwtPayload => {
  try {
    const claims = jwt.verify(token, secret);
    if (typeof claims === 'object') return claims;
  } catch {
    // Reported below: the caller learns nothing about why a token was refused.
  }
  throw new AppError(401, 'Invalid or expired token');
};

/**
 * Turns verified token claims into an account that exists and is allowed in right now.
 * A token stays valid until it expires, so a deleted or blocked account is caught here.
 */
const loadAccount = async ({ id, role }: JwtPayload): Promise<Account> => {
  const record = isValidObjectId(id) ? await findAccount(role, id) : null;
  if (!record) throw new AppError(401, 'Invalid or expired token');
  if (record.isBlocked) throw new AppError(403, 'User is blocked');
  return { id: String(id), role, username: record.username };
};

export const accountFromAccessToken = async (token: string): Promise<Account> =>
  loadAccount(verify(token, process.env.JWT_SECRET!));

/** Google logins used to issue refresh tokens without a role. Only students can log in that way. */
export const accountFromRefreshToken = async (token: string): Promise<Account> =>
  loadAccount({ role: 'user', ...verify(token, process.env.JWT_REFRESH_SECRET!) });
