import { mkdirSync } from 'node:fs';
import { config } from '../config.js';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface Database {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(text: string): Promise<void>;
  transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

class PgDatabase implements Database {
  constructor(private readonly pool: import('pg').Pool) {}

  async query<T>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const result = await this.pool.query(text, params);
    return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
  }

  async exec(text: string): Promise<void> {
    await this.pool.query(text);
  }

  async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const tx: Database = {
      query: <U>(text: string, params: unknown[] = []) => client.query(text, params).then((r) => ({ rows: r.rows as U[], rowCount: r.rowCount ?? 0 })),
      exec: (text: string) => client.query(text).then(() => undefined),
      transaction: (nested) => nested(tx),
      close: async () => undefined,
    };
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteDatabase implements Database {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: import('@electric-sql/pglite').PGlite) {}

  async query<T>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const result = await this.db.query<T>(text, params as never[]);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  }

  async exec(text: string): Promise<void> {
    await this.db.exec(text);
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      const tx: Database = {
        query: <U>(text: string, params: unknown[] = []) => this.query<U>(text, params),
        exec: (text: string) => this.exec(text),
        transaction: (nested) => nested(tx),
        close: async () => undefined,
      };
      await this.exec('BEGIN');
      try {
        const result = await fn(tx);
        await this.exec('COMMIT');
        return result;
      } catch (error) {
        await this.exec('ROLLBACK');
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

let database: Database | null = null;

export async function createDatabase(): Promise<Database> {
  if (database) return database;
  if (config.database.driver === 'pg') {
    const { Pool } = await import('pg');
    database = new PgDatabase(new Pool({ connectionString: config.database.url, max: 20 }));
    await database.query('SELECT 1');
  } else {
    mkdirSync(config.database.pgliteDir, { recursive: true });
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(config.database.pgliteDir);
    await db.waitReady;
    database = new PGliteDatabase(db);
  }
  return database;
}

export function getDb(): Database {
  if (!database) throw new Error('Database not initialised. Call createDatabase() first.');
  return database;
}

export async function closeDatabase(): Promise<void> {
  await database?.close();
  database = null;
}
