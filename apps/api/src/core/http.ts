import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, isUniqueViolation } from './errors.js';

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function ok<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ success: true, data });
}

export function fail(res: Response, error: unknown): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Invalid input', details: error.flatten() } });
    return;
  }
  if (isUniqueViolation(error)) {
    res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'A record with these details already exists' } });
    return;
  }
  // body-parser errors (malformed JSON, payload too large) are client errors, not 500s.
  const parserError = error as { type?: string; status?: number; statusCode?: number; expose?: boolean } | null;
  if (parserError && (parserError.type === 'entity.parse.failed' || parserError.type === 'entity.too.large')) {
    const tooLarge = parserError.type === 'entity.too.large';
    res.status(tooLarge ? 413 : 400).json({
      success: false,
      error: { code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION', message: tooLarge ? 'Request body is too large' : 'Malformed JSON body' },
    });
    return;
  }
  if (parserError && parserError.expose && (parserError.status === 400 || parserError.statusCode === 400)) {
    res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Bad request' } });
    return;
  }
  console.error('[http] unhandled error', error);
  res.status(500).json({ success: false, error: { code: 'INTERNAL', message: 'Something went wrong' } });
}

export interface Page {
  page: number;
  limit: number;
  offset: number;
}

export function pagination(req: Request): Page {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  return { page, limit, offset: (page - 1) * limit };
}

export function parseId(value: string, label = 'id'): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new AppError(400, 'BAD_REQUEST', `Invalid ${label}`);
  }
  return value;
}
