import { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/AppError';

const hasOperatorKey = (input: unknown): boolean => {
  const pending = [input];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('$')) return true;
      pending.push(child);
    }
  }
  return false;
};

/**
 * `?id[$ne]=x` and `{"id": {"$ne": "x"}}` both parse into objects that MongoDB would run as
 * operators. No client of this API sends such keys, so they are refused outright. Values may
 * contain "$". This is a second line of defence: endpoints still check that ids are strings.
 */
export const rejectMongoOperators = (req: Request, _res: Response, next: NextFunction): void => {
  const found = hasOperatorKey(req.query) || hasOperatorKey(req.body);
  next(found ? new AppError(400, 'Invalid request') : undefined);
};
