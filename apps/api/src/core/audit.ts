import type { Request } from 'express';
import { getDb } from '../db/index.js';

export interface AuditInput {
  restaurantId?: string | null;
  branchId?: string | null;
  actorId?: string | null;
  actorType?: string;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  req?: Request;
}

export async function audit(input: AuditInput): Promise<void> {
  await getDb().query(
    `INSERT INTO audit_logs
      (restaurant_id, branch_id, actor_id, actor_type, action, entity, entity_id, before, after, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      input.restaurantId ?? null,
      input.branchId ?? null,
      input.actorId ?? null,
      input.actorType ?? 'user',
      input.action,
      input.entity,
      input.entityId ?? null,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.req?.ip ?? null,
      input.req?.get('user-agent') ?? null,
    ],
  );
}
