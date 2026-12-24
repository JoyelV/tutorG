import { randomBytes } from 'crypto';
import { ClientSession, Types } from 'mongoose';
import Session from '../models/Session';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';
import { newSecret, sha256 } from '../utils/secrets';
import { socketService } from '../utils/socketService';
import { inTransaction } from '../utils/transaction';
import { accountModel, accountOfSession, justReplaced, parseRefreshToken, Role, signAccessToken } from './accountService';

const SESSION_LASTS = 7 * 24 * 60 * 60 * 1000;

export interface Login {
  accessToken: string;
  /** Absent when another request has just replaced it: the browser already has the newer cookie. */
  refreshToken?: string;
  expiresAt: Date;
}

/**
 * Starts a session for an account whose password has just been checked.
 *
 * The password may be changed between that check and now, and the change ends all sessions. So the
 * password must still be the same here, and `loginCount` makes both transactions write to the
 * account: MongoDB then runs one after the other, and an old password never leaves a session behind.
 */
export const openSession = async (role: Role, account: { _id: Types.ObjectId; password: string }): Promise<Login> => {
  const sessionId = randomBytes(16).toString('hex');
  const secret = newSecret();
  const expiresAt = new Date(Date.now() + SESSION_LASTS);
  await inTransaction(async (tx) => {
    const current = await accountModel(role).updateOne(
      { _id: account._id, password: account.password, isBlocked: { $ne: true } },
      { $inc: { loginCount: 1 }, $set: { onlineStatus: true } },
      { session: tx },
    );
    if (current.matchedCount === 0) throw new AppError(401, 'Please log in again');
    await Session.create([{ _id: sessionId, accountId: account._id, role, refreshHash: sha256(secret), expiresAt }], { session: tx });
  });
  return { accessToken: signAccessToken(sessionId), refreshToken: `${sessionId}.${secret}`, expiresAt };
};

/**
 * Exchanges a refresh token for a new access token and a new refresh token. Each one works once.
 *
 * Two tabs may send the same token at the same moment. One gets the new token; the other, which finds
 * it replaced a moment ago, gets only an access token. A token that was replaced earlier has been
 * copied, and nobody can tell which holder is the thief, so the session ends for both.
 */
export const refreshSession = async (token: unknown): Promise<Login> => {
  const { sessionId, hash } = parseRefreshToken(token);
  const secret = newSecret();
  const replaced = await Session.findOneAndUpdate(
    { _id: sessionId, refreshHash: hash },
    { refreshHash: sha256(secret), previousHash: hash, rotatedAt: new Date() },
  );
  const session = replaced ?? await Session.findOne({ _id: sessionId, ...justReplaced(hash) });
  if (!session) {
    const { deletedCount } = await Session.deleteOne({ _id: sessionId });
    if (deletedCount > 0) {
      socketService.disconnectSession(sessionId);
      logger.warn('A used refresh token was sent again. Its session has been ended.');
    }
  }
  await accountOfSession(session);
  return {
    accessToken: signAccessToken(sessionId),
    refreshToken: replaced ? `${sessionId}.${secret}` : undefined,
    expiresAt: session!.expiresAt,
  };
};

export const endSession = async (sessionId: string): Promise<void> => {
  await Session.deleteOne({ _id: sessionId });
  socketService.disconnectSession(sessionId);
};

/** Deletes the sessions of an account, all or all but one. Call `disconnectAccount` once `tx` has committed. */
export const deleteSessions = async (accountId: unknown, tx?: ClientSession, except?: string): Promise<void> => {
  await Session.deleteMany({ accountId, ...(except && { _id: { $ne: except } }) } as any, { session: tx });
};

export const endAllSessions = async (accountId: string): Promise<void> => {
  await deleteSessions(accountId);
  socketService.disconnectAccount(accountId);
};
