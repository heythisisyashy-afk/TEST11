import { createServer } from 'node:http';
import { config } from './config.js';
import { createApp } from './app.js';
import { closeDatabase } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { seed } from './db/seed.js';
import { realtime } from './core/realtime.js';

await runMigrations();
if (process.env.RUN_SEED === 'true') await seed();

const app = createApp();
const server = createServer(app);
realtime.attach(server);

server.listen(config.port, () => {
  console.log(`[server] RestroOS API listening on http://localhost:${config.port}`);
  console.log(`[server] database driver: ${config.database.driver}`);
});

const shutdown = async (): Promise<void> => {
  realtime.close();
  server.close();
  await closeDatabase();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
