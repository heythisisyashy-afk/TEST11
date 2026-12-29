import type { Request } from 'express';
import { errors } from './errors.js';

export function requireRestaurant(req: Request): string {
  if (!req.ctx.restaurantId) throw errors.forbidden('Restaurant context is required');
  return req.ctx.restaurantId;
}

export function requireBranch(req: Request): string {
  if (!req.ctx.activeBranchId) throw errors.forbidden('Branch context is required. Send x-branch-id header.');
  return req.ctx.activeBranchId;
}

export function optionalBranch(req: Request): string | undefined {
  return req.ctx.activeBranchId;
}

export function assertBranchAllowed(req: Request, branchId: string): void {
  if (!req.ctx.isPlatform && !req.ctx.branchIds.includes(branchId)) {
    throw errors.forbidden('Branch is not available to this account');
  }
}

export function assertRestaurantAllowed(req: Request, restaurantId: string): void {
  if (!req.ctx.isPlatform && req.ctx.restaurantId !== restaurantId) {
    throw errors.forbidden('Restaurant is not available to this account');
  }
}

export function requestMeta(req: Request): { ip?: string; userAgent?: string } {
  return {
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
  };
}
