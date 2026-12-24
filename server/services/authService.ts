import bcrypt from 'bcrypt';
import { OAuth2Client } from 'google-auth-library';
import EmailToken, { IEmailToken } from '../models/EmailToken';
import PendingRegistration from '../models/PendingRegistration';
import User from '../models/User';
import { AppError } from '../utils/AppError';
import * as mail from '../utils/emailService';
import { newCode, newSecret, sha256 } from '../utils/secrets';
import { socketService } from '../utils/socketService';
import { inTransaction, isDuplicateKey } from '../utils/transaction';
import { Account, accountModel, Role } from './accountService';
import { clearAttempts, countAttempt, HOUR, MINUTE, uncountAttempt } from './attemptLimiter';
import { deleteSessions, Login, openSession } from './sessionService';

const LINK_LASTS = 30 * MINUTE;
const CODE_LASTS = 10 * MINUTE;

const hashPassword = (password: string) => bcrypt.hash(password, 10);

/** Compared against when there is no account, so that both cases take as long. */
const decoyHash = hashPassword(newSecret());

/* ---------- Login ---------- */

/**
 * Two limits, because each alone can be avoided: one address can try many accounts, and many
 * addresses can try one account. The account limit also counts accounts that do not exist.
 */
export const login = async (role: Role, email: string, password: string, ip: string) => {
  const byIp = `login:ip:${ip}`;
  const byAccount = `login:${role}:${email}`;
  await countAttempt(byIp, 20, 15 * MINUTE);
  await countAttempt(byAccount, 5, 15 * MINUTE);

  const account = await accountModel(role).findOne({ email });
  const matches = await bcrypt.compare(password, account?.password ?? await decoyHash);
  if (!account || !matches) throw new AppError(401, 'Invalid email or password');
  // Only someone who knows the password learns this.
  if (account.isBlocked) throw new AppError(403, 'This account is blocked');

  const session = await openSession(role, account);
  // The address limit is only given back, not cleared: an attacker may own one valid account.
  await Promise.all([clearAttempts(byAccount), uncountAttempt(byIp)]);
  return { account, session };
};

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

export const googleLogin = async (idToken: string): Promise<{ account: any; session: Login }> => {
  if (!process.env.GOOGLE_CLIENT_ID) throw new AppError(503, 'Google sign-in is not available');
  const ticket = await googleClient
    .verifyIdToken({ idToken, audience: process.env.GOOGLE_CLIENT_ID })
    .catch(() => { throw new AppError(401, 'Google sign-in failed'); });
  const { email, email_verified, name } = ticket.getPayload() ?? {};
  // The address decides which account is opened, so Google must have verified it.
  if (!email || !email_verified || !name) throw new AppError(401, 'Google sign-in failed');

  const account = await User.findOne({ email })
    ?? await User.create({ email, username: name, password: await hashPassword(newSecret()), role: 'user' });
  if (account.isBlocked) throw new AppError(403, 'This account is blocked');
  return { account, session: await openSession('user', account) };
};

/* ---------- Registration ---------- */

/**
 * Returns an id that the browser must send back with the emailed code. It ties the code to the
 * password typed in that browser, so nobody can get their own password confirmed by the owner of the
 * address. An address that already has an account gets the same answer and a different email.
 */
export const startRegistration = async (username: string, email: string, password: string): Promise<string> => {
  await countAttempt(`mail:registration:${email}`, 5, HOUR);
  const registrationId = newSecret();
  const code = newCode();
  await PendingRegistration.create({
    _id: sha256(registrationId), username, email, passwordHash: await hashPassword(password),
    codeHash: sha256(`${registrationId}:${code}`), attemptsLeft: 5, expiresAt: new Date(Date.now() + CODE_LASTS),
  });
  if (await User.exists({ email })) mail.sendAlreadyRegistered(email);
  else mail.sendRegistrationCode(email, code);
  return registrationId;
};

export const finishRegistration = async (registrationId: string, code: string): Promise<void> => {
  const refused = () => new AppError(400, 'This code is wrong or has expired');
  const _id = sha256(registrationId);
  // The attempt is taken before the code is compared, so guesses sent together cannot exceed five.
  const pending = await PendingRegistration.findOneAndUpdate(
    { _id, attemptsLeft: { $gt: 0 }, expiresAt: { $gt: new Date() } }, { $inc: { attemptsLeft: -1 } });
  if (!pending || pending.codeHash !== sha256(`${registrationId}:${code}`)) throw refused();

  try {
    await inTransaction(async (tx) => {
      const { deletedCount } = await PendingRegistration.deleteOne({ _id }, { session: tx });
      if (deletedCount === 0) throw refused();
      const { username, email, passwordHash } = pending;
      await User.create([{ username, email, password: passwordHash }], { session: tx });
    });
  } catch (error) {
    throw isDuplicateKey(error) ? refused() : error;
  }
};

/* ---------- Links sent by email ---------- */

const PAGES: Record<Role, string> = { user: '', instructor: '/instructor', admin: '/admin' };

/** The token is in the fragment, which browsers do not send to servers: it reaches no log or Referer header. */
const newLink = async (path: string, token: Omit<IEmailToken, '_id' | 'expiresAt'>): Promise<string> => {
  const secret = newSecret();
  await EmailToken.create({ ...token, _id: sha256(secret), expiresAt: new Date(Date.now() + LINK_LASTS) });
  return `${process.env.CLIENT_URL || 'http://localhost:3000'}${path}#token=${secret}`;
};

const invalidLink = () => new AppError(400, 'This link is invalid or has expired');

/** Earlier links stay valid, so nobody can disable someone's link by asking for another. */
export const requestPasswordReset = async (role: Role, email: string): Promise<void> => {
  const account = await accountModel(role).findOne({ email });
  if (!account || account.isBlocked) return;
  const link = await newLink(`${PAGES[role]}/reset-password`, { purpose: 'password-reset', role, accountId: account._id, email });
  mail.sendPasswordResetLink(email, link);
};

export const countPasswordResetRequest = (role: Role, email: string): Promise<void> =>
  countAttempt(`mail:password-reset:${role}:${email}`, 5, HOUR);

export const resetPassword = async (role: Role, secret: string, newPassword: string): Promise<void> => {
  const link = { _id: sha256(secret), purpose: 'password-reset', role, expiresAt: { $gt: new Date() } } as const;
  if (!await EmailToken.exists(link)) throw invalidLink(); // before the slow hash
  const password = await hashPassword(newPassword);

  const { accountId, email } = await inTransaction(async (tx) => {
    // Deleting the link uses it up. Of two requests, the second finds nothing.
    const used = await EmailToken.findOneAndDelete(link, { session: tx });
    if (!used) throw invalidLink();
    const { matchedCount } = await accountModel(role).updateOne(
      { _id: used.accountId, email: used.email, isBlocked: { $ne: true } }, { password }, { session: tx });
    if (matchedCount === 0) throw invalidLink();
    await EmailToken.deleteMany({ accountId: used.accountId }, { session: tx });
    await deleteSessions(used.accountId, tx);
    return used;
  });

  socketService.disconnectAccount(String(accountId));
  await clearAttempts(`login:${role}:${email}`);
  mail.sendPasswordChanged(email);
};

/* ---------- Changes by someone who is logged in ---------- */

/** A stolen session alone must not be enough to take over an account. */
const checkOwnPassword = async (me: Account, password: string) => {
  const key = `password-check:${me.role}:${me.id}`;
  await countAttempt(key, 5, 15 * MINUTE);
  const account = await accountModel(me.role).findById(me.id);
  // Not 401 or 403, which make the browser end the session.
  if (!account || !await bcrypt.compare(password, account.password)) throw new AppError(400, 'Current password is incorrect');
  await clearAttempts(key);
  return account;
};

/** Ends every other session and cancels every open link. */
export const changePassword = async (me: Account, currentPassword: string, newPassword: string): Promise<void> => {
  const account = await checkOwnPassword(me, currentPassword);
  const password = await hashPassword(newPassword);
  await inTransaction(async (tx) => {
    const { matchedCount } = await accountModel(me.role).updateOne(
      { _id: me.id, password: account.password }, { password }, { session: tx });
    if (matchedCount === 0) throw new AppError(409, 'The password was changed at the same time. Please try again.');
    await EmailToken.deleteMany({ accountId: me.id }, { session: tx });
    await deleteSessions(me.id, tx, me.sessionId);
  });
  socketService.disconnectAccount(me.id, me.sessionId);
  mail.sendPasswordChanged(account.email);
};

/** Changes nothing yet. An address that is taken gets the same answer, and no email. */
export const requestEmailChange = async (me: Account, newEmail: string, currentPassword: string): Promise<void> => {
  const account = await checkOwnPassword(me, currentPassword);
  if (newEmail === account.email) throw new AppError(400, 'This is already your email address');
  await countAttempt(`mail:email-change:${me.role}:${me.id}`, 5, HOUR);

  mail.sendEmailChangeRequested(account.email, newEmail);
  if (await accountModel(me.role).exists({ email: newEmail })) return;
  await EmailToken.deleteMany({ accountId: me.id, purpose: 'email-change' });
  const link = await newLink('/confirm-email', { purpose: 'email-change', role: me.role, accountId: account._id, email: newEmail });
  mail.sendEmailChangeLink(newEmail, link);
};

/**
 * Needs the link and a login to the same account. If the address was mistyped, the stranger who
 * received the link cannot attach it to the account and then reset the password.
 */
export const confirmEmailChange = async (me: Account, secret: string): Promise<string> => {
  const link = { _id: sha256(secret), purpose: 'email-change', role: me.role, accountId: me.id, expiresAt: { $gt: new Date() } } as const;
  try {
    const [before, after] = await inTransaction(async (tx) => {
      const used = await EmailToken.findOneAndDelete(link as any, { session: tx });
      if (!used) throw invalidLink();
      const account = await accountModel(me.role).findOneAndUpdate({ _id: me.id }, { email: used.email }, { session: tx });
      if (!account) throw invalidLink();
      await EmailToken.deleteMany({ accountId: me.id }, { session: tx });
      await deleteSessions(me.id, tx, me.sessionId);
      return [account.email as string, used.email];
    });
    socketService.disconnectAccount(me.id, me.sessionId);
    mail.sendEmailChanged(before, after);
    return after;
  } catch (error) {
    // Someone else registered the address in the meantime. The unique index is what decides.
    throw isDuplicateKey(error) ? new AppError(409, 'This email address can no longer be used') : error;
  }
};
