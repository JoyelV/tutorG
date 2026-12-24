import { CookieOptions, Request, Response } from 'express';
import { clientIp } from '../middlewares/rateLimiter';
import { Account, accountModel, Role } from '../services/accountService';
import * as auth from '../services/authService';
import { endSession, Login, refreshSession } from '../services/sessionService';
import { ApiResponse } from '../utils/ApiResponse';
import { asyncHandler } from '../utils/asyncHandler';
import { logger } from '../utils/logger';
import { AuthenticatedRequest } from '../utils/VerifyToken';

const cookie = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
});

const setRefreshCookie = (res: Response, { refreshToken, expiresAt }: Login) => {
  if (refreshToken) res.cookie('refreshToken', refreshToken, { ...cookie(), expires: expiresAt });
};

const ok = (res: Response, data: unknown, message: string) => res.status(200).json(new ApiResponse(200, data, message));

const sendLogin = (res: Response, role: Role, { account, session }: { account: any; session: Login }) => {
  setRefreshCookie(res, session);
  ok(res, { token: session.accessToken, user: { id: account._id, username: account.username, role } }, 'Login successful');
};

const me = (req: AuthenticatedRequest): Account => req.account!;

/** The same sign-in rules for students, instructors and admins. The route fixes the role, never the request. */
export const authController = (role: Role) => ({
  login: asyncHandler(async (req: Request, res: Response) => {
    sendLogin(res, role, await auth.login(role, req.body.email, req.body.password, clientIp(req)));
  }),

  forgotPassword: asyncHandler(async (req: Request, res: Response) => {
    const { email } = req.body;
    await auth.countPasswordResetRequest(role, email);
    // Not awaited: the answer must not take longer when there is an account.
    auth.requestPasswordReset(role, email).catch((error) => logger.error(`Password reset request failed: ${error?.name}`));
    ok(res, null, 'If this address has an account, we have sent a link to it.');
  }),

  resetPassword: asyncHandler(async (req: Request, res: Response) => {
    await auth.resetPassword(role, req.body.token, req.body.newPassword);
    ok(res, null, 'Your password was changed. Please log in.');
  }),
});

export const googleSignIn = asyncHandler(async (req: Request, res: Response) => {
  sendLogin(res, 'user', await auth.googleLogin(req.body.token));
});

export const register = asyncHandler(async (req: Request, res: Response) => {
  const { username, email, password } = req.body;
  ok(res, { registrationId: await auth.startRegistration(username, email, password) }, 'We have sent you an email. Please check your inbox.');
});

export const verifyRegistration = asyncHandler(async (req: Request, res: Response) => {
  await auth.finishRegistration(req.body.registrationId, req.body.otp);
  res.status(201).json(new ApiResponse(201, null, 'User registered successfully'));
});

/** The body stays `{ token }`, without the usual wrapper: the client reads it that way. */
export const refreshAccessToken = asyncHandler(async (req: Request, res: Response) => {
  const session = await refreshSession(req.cookies?.refreshToken).catch((error) => {
    res.clearCookie('refreshToken', cookie());
    throw error;
  });
  setRefreshCookie(res, session);
  res.status(200).json({ token: session.accessToken });
});

export const logout = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { id, role, sessionId } = me(req);
  await endSession(sessionId);
  await accountModel(role).updateOne({ _id: id }, { onlineStatus: false });
  res.clearCookie('refreshToken', cookie());
  ok(res, null, 'Logout successful');
});

export const changePassword = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await auth.changePassword(me(req), req.body.currentPassword, req.body.newPassword);
  ok(res, null, 'Password updated successfully');
});

export const requestEmailChange = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await auth.requestEmailChange(me(req), req.body.newEmail, req.body.currentPassword);
  ok(res, null, 'If this address can be used, we have sent a link to it. Your email address changes when you open the link.');
});

export const confirmEmailChange = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  ok(res, { email: await auth.confirmEmailChange(me(req), req.body.token) }, 'Your email address was changed');
});
