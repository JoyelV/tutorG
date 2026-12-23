import { Request, Response, NextFunction } from 'express';
import { ZodTypeAny, ZodError } from 'zod';
import { AppError } from '../utils/AppError';

/**
 * Validates a request and keeps only the body fields the schema declares, so a schema is also
 * the allow-list of what a client may set. Any other field is dropped before the controller.
 */
export const validate = (schema: ZodTypeAny) => async (req: Request, res: Response, next: NextFunction) => {
    try {
        const parsed = await schema.parseAsync({
            body: req.body,
            query: req.query,
            params: req.params,
        }) as { body?: unknown };
        if (parsed.body !== undefined) req.body = parsed.body;
        return next();
    } catch (error) {
        if (error instanceof ZodError) {
            const errorMessage = error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ');
            return next(new AppError(400, errorMessage));
        }
        return next(error);
    }
};
