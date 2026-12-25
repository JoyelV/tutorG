import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';

/** Safe, generic text for a client-error status that did not come from an AppError. */
const GENERIC_CLIENT_MESSAGE: Record<number, string> = {
  400: 'Bad request',
  401: 'Authentication is required',
  403: 'You do not have access to this resource',
  404: 'Not found',
  409: 'Conflict',
  422: 'The request could not be processed',
  429: 'Too many requests',
};

/**
 * Global error-handling middleware.
 *
 * Trust boundary: an {@link AppError} is one we raised deliberately, so its status and message are
 * safe to return to the client. Anything else — a Mongoose CastError or ValidationError, a raw
 * database driver error, or an unexpected bug — must NEVER have its message, model/field names,
 * query shape or stack sent to the client, because those leak internal details. Such an error is
 * answered with a generic message (and 500 unless it carries an explicit client-error status).
 * The full detail is logged server-side for developers, and the stack is returned only in
 * development.
 */
export const errorHandler = (
  err: any,
  req: Request,
  _res: Response,
  _next: NextFunction,
): void => {
  void _next;
  const isDevelopment = process.env.NODE_ENV === 'development';
  const operational = err instanceof AppError;

  // Status: trust an AppError's status. For any other error accept only an explicit client-error
  // (4xx) status it carries (e.g. a body-parser 400); otherwise treat it as an unexpected 500.
  let statusCode = 500;
  if (operational) {
    statusCode = err.statusCode;
  } else {
    const carried = typeof err?.statusCode === 'number' ? err.statusCode
      : typeof err?.status === 'number' ? err.status
        : undefined;
    if (carried !== undefined && carried >= 400 && carried < 500) statusCode = carried;
  }

  // Message: an AppError's message was written by us and is safe. Every other error gets a
  // generic message so nothing internal (library text, field names, SQL/Mongo detail) leaks.
  const message = operational
    ? err.message
    : (GENERIC_CLIENT_MESSAGE[statusCode] ?? 'Internal Server Error');

  // Full detail stays on the server. An unexpected (non-operational) error also logs its stack.
  logger.error(`[ERROR] ${req.method} ${req.path} -> ${statusCode} ${err?.name || 'Error'}: ${err?.message ?? ''}`);
  if (!operational && err?.stack) logger.error(err.stack);

  _res.status(statusCode).json({
    success: false,
    statusCode,
    message,
    // Never in production; a server where NODE_ENV was forgotten still must not leak code.
    stack: isDevelopment ? (err?.stack ?? null) : null,
  });
};
