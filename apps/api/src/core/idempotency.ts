import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../db/index.js';
import { errors } from './errors.js';

type Handler = (req: Request, res: Response) => Promise<{ status: number; body: unknown }>;

/**
 * Wraps a mutating endpoint so a repeated key returns the original response.
 * Clients should send `Idempotency-Key` (or `idempotencyKey` in the body).
 */
export function idempotent(scope: string, handler: Handler) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const key = (req.get('idempotency-key') ?? (req.body?.idempotencyKey as string | undefined) ?? '').trim();
      if (!key) throw errors.badRequest('Idempotency-Key header is required');
      const db = getDb();
      const restaurantId = req.ctx?.restaurantId ?? null;
      const scopeParams = [scope, key, restaurantId];

      const claimed = await db.query<{ id: string; response_status: number; response_body: unknown }>(
        `INSERT INTO idempotency_keys (scope, key, restaurant_id, response_status, response_body)
         VALUES ($1, $2, $3, 102, '{}'::jsonb)
         ON CONFLICT (scope, key, COALESCE(restaurant_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO NOTHING
         RETURNING id, response_status, response_body`,
        scopeParams,
      );

      if (!claimed.rows[0]) {
        const existing = await db.query<{ response_status: number; response_body: unknown }>(
          `SELECT response_status, response_body FROM idempotency_keys
            WHERE scope = $1 AND key = $2 AND COALESCE(restaurant_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)`,
          scopeParams,
        );
        const row = existing.rows[0];
        if (!row) throw errors.internal('Idempotency store inconsistent');
        if (row.response_status === 102) throw errors.conflict('Duplicate request is still processing');
        res.status(row.response_status).json(row.response_body);
        return;
      }

      try {
        const result = await handler(req, res);
        await db.query(
          `UPDATE idempotency_keys SET response_status = $1, response_body = $2 WHERE id = $3`,
          [result.status, JSON.stringify(result.body), claimed.rows[0].id],
        );
        res.status(result.status).json(result.body);
      } catch (error) {
        await db.query('DELETE FROM idempotency_keys WHERE id = $1', [claimed.rows[0].id]);
        throw error;
      }
    } catch (error) {
      next(error);
    }
  };
}
