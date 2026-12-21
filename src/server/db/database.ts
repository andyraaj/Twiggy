import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase, type SqlValue } from 'sql.js';
import { Pool, type PoolClient } from 'pg';
import { POSTGRES_SCHEMA, SQLITE_SCHEMA } from './schema.js';

export type DbParam = string | number | null | boolean | undefined;

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: DbParam[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: DbParam[]): Promise<T | undefined>;
  run(sql: string, params?: DbParam[]): Promise<{ changes: number }>;
}

export interface DbClient extends DbExecutor {
  readonly dialect: 'sqlite' | 'postgres';
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function normalizeParams(params?: DbParam[]): SqlValue[] {
  if (!params) return [];
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

function toPgPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

class SqliteDbClient implements DbClient {
  readonly dialect = 'sqlite' as const;
  private db: SqlJsDatabase;
  private filePath: string | null;
  private inTransaction = false;

  constructor(db: SqlJsDatabase, filePath: string | null) {
    this.db = db;
    this.filePath = filePath;
  }

  private persist(): void {
    if (!this.filePath || this.inTransaction) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const data = this.db.export();
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(data));
    fs.renameSync(tmp, this.filePath);
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
    this.persist();
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: DbParam[],
  ): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  async get<T = Record<string, unknown>>(
    sql: string,
    params?: DbParam[],
  ): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params?: DbParam[]): Promise<{ changes: number }> {
    this.db.run(sql, normalizeParams(params));
    const changes = this.db.getRowsModified();
    this.persist();
    return { changes };
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn(this);
    }
    this.inTransaction = true;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      this.inTransaction = false;
      this.persist();
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure if connection reset
      }
      this.inTransaction = false;
      throw err;
    }
  }

  async close(): Promise<void> {
    this.persist();
    this.db.close();
  }
}

class PostgresDbClient implements DbClient {
  readonly dialect = 'postgres' as const;
  private pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  private wrapClient(client: PoolClient | Pool): DbExecutor {
    return {
      async query<T = Record<string, unknown>>(
        sql: string,
        params?: DbParam[],
      ): Promise<T[]> {
        const res = await client.query(
          toPgPlaceholders(sql),
          normalizeParams(params),
        );
        return res.rows as T[];
      },
      async get<T = Record<string, unknown>>(
        sql: string,
        params?: DbParam[],
      ): Promise<T | undefined> {
        const res = await client.query(
          toPgPlaceholders(sql),
          normalizeParams(params),
        );
        return res.rows[0] as T | undefined;
      },
      async run(sql: string, params?: DbParam[]): Promise<{ changes: number }> {
        const res = await client.query(
          toPgPlaceholders(sql),
          normalizeParams(params),
        );
        return { changes: res.rowCount ?? 0 };
      },
    };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: DbParam[],
  ): Promise<T[]> {
    return this.wrapClient(this.pool).query<T>(sql, params);
  }

  async get<T = Record<string, unknown>>(
    sql: string,
    params?: DbParam[],
  ): Promise<T | undefined> {
    return this.wrapClient(this.pool).get<T>(sql, params);
  }

  async run(sql: string, params?: DbParam[]): Promise<{ changes: number }> {
    return this.wrapClient(this.pool).run(sql, params);
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(this.wrapClient(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function createDatabase(options: {
  databaseUrl?: string;
  sqlitePath?: string;
  inMemory?: boolean;
}): Promise<DbClient> {
  if (options.databaseUrl && /^postgres(ql)?:\/\//i.test(options.databaseUrl)) {
    const isLocal =
      options.databaseUrl.includes('localhost') ||
      options.databaseUrl.includes('127.0.0.1');
    const disableSsl = options.databaseUrl.includes('sslmode=disable');
    const pool = new Pool({
      connectionString: options.databaseUrl,
      ssl: isLocal || disableSsl ? undefined : { rejectUnauthorized: false },
    });
    const db = new PostgresDbClient(pool);
    await db.exec(POSTGRES_SCHEMA);
    return db;
  }

  const SQL = await initSqlJs();
  let rawDb: SqlJsDatabase;
  const targetPath = options.inMemory ? null : (options.sqlitePath ?? null);
  if (targetPath && fs.existsSync(targetPath)) {
    const buf = fs.readFileSync(targetPath);
    rawDb = new SQL.Database(buf);
  } else {
    rawDb = new SQL.Database();
  }
  rawDb.exec('PRAGMA foreign_keys = ON;');
  const db = new SqliteDbClient(rawDb, targetPath);
  await db.exec(SQLITE_SCHEMA);
  return db;
}
