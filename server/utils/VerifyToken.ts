import jwt from 'jsonwebtoken';
import { NextFunction, Request, Response } from 'express';
import { accountFromAccessToken, accountFromRefreshToken, Role } from '../services/accountService';
import { AppError } from './AppError';
import { asyncHandler } from './asyncHandler';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  role?: Role;
  file?: Express.Multer.File;
}

const bearerToken = (req: Request): string | undefined => req.headers.authorization?.split(' ')[1];

const authenticate = async (req: AuthenticatedRequest, token: string): Promise<void> => {
  const account = await accountFromAccessToken(token);
  req.userId = account.id;
  req.role = account.role;
};

/** Requires a login. `req.userId` and `req.role` are the only trustworthy identity in a request. */
export const verifyToken = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
  const token = bearerToken(req);
  if (!token) throw new AppError(401, 'Authentication is required');
  await authenticate(req, token);
  next();
});

/** Must run after verifyToken. Refuses every role that is not listed. */
export const requireRole = (...allowed: Role[]) =>
  asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.role || !allowed.includes(req.role)) {
      throw new AppError(403, 'You do not have access to this resource');
    }
    next();
  });

/** For public routes that show more to some callers: a missing or bad token means a visitor. */
export const identifyCaller = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
  const token = bearerToken(req);
  if (token) {
    await authenticate(req, token).catch((error) => {
      if (!(error instanceof AppError)) throw error;
    });
  }
  next();
});

export const refreshAccessToken = async (req: Request, res: Response): Promise<void> => {
  const refreshToken = req.cookies?.refreshToken;

  if (!refreshToken) {
    res.status(401).json({ message: 'Refresh token is required' });
    return;
  }

  try {
    const { id, role } = await accountFromRefreshToken(refreshToken);
    res.status(200).json({ token: jwt.sign({ id, role }, process.env.JWT_SECRET!, { expiresIn: '15m' }) });
  } catch (error) {
    if (!(error instanceof AppError)) {
      res.status(500).json({ message: 'Unable to refresh the session' });
      return;
    }
    res.status(403).json({ message: 'Invalid or expired refresh token' });
  }
};
