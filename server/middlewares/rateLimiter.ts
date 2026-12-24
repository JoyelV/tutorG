import { NextFunction, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { countAttempt } from '../services/attemptLimiter';
import { asyncHandler } from '../utils/asyncHandler';

/**
 * `req.ip` ignores X-Forwarded-For, which anyone can write, except for the proxies counted in
 * TRUST_PROXY_HOPS. One home has a whole range of IPv6 addresses, so the range is what counts.
 */
export const clientIp = (req: Request): string => ipKeyGenerator(req.ip ?? 'unknown');

/** Counted in the database, unlike generalRateLimiter, so a restart does not reset it. */
export const limitByIp = (action: string, limit: number, windowMs: number) =>
  asyncHandler(async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    await countAttempt(`${action}:ip:${clientIp(req)}`, limit, windowMs);
    next();
  });

export const generalRateLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 100, // Limit each IP to 100 requests per minute
    message: {
        message: 'Too many requests from this IP, please try again after a minute',
    },
    standardHeaders: true,
    legacyHeaders: false,
});
