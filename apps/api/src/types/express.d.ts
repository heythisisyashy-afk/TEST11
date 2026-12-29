import type { AuthUser, QrSession } from '@restro/shared';

declare global {
  namespace Express {
    interface Request {
      ctx: {
        user?: AuthUser;
        restaurantId?: string | null;
        branchIds: string[];
        activeBranchId?: string;
        isPlatform: boolean;
        ip?: string;
        userAgent?: string;
        qr?: QrSession;
        roles: string[];
      };
    }
  }
}

export {};
