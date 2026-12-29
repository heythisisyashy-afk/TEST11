import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { config, isAllowedWebOrigin } from './config.js';
import { fail, ok } from './core/http.js';
import { registerRoutes } from './routes.js';

export function createApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: config.isProd ? undefined : false }));
  app.use(cors({
    origin: (origin, callback) => {
      // Same-origin / server-to-server requests have no Origin header.
      if (!origin) return callback(null, true);
      // Configured web origins + Cloudflare Pages preview deployments (https://<hash>.restro-os.pages.dev).
      if (isAllowedWebOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  }));
  app.use(compression());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  const uploadDir = config.storage.uploadDir;
  if (existsSync(uploadDir)) app.use('/uploads', express.static(uploadDir));

  app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'restro-api', time: new Date().toISOString() }));

  registerRoutes(app);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Endpoint not found' } });
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => fail(res, error));
  return app;
}

export function healthPayload(): Record<string, unknown> {
  return { status: 'ok', data: ok };
}
