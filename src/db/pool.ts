import pg from 'pg';
import { env } from '../config/env.js';

// NUMERIC -> number (valores monetários com 2 casas cabem com folga em double)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// BIGINT -> number (ids da RevGás estão bem abaixo de 2^53)
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: env.PG_POOL_MAX });

export type Db = pg.Pool | pg.PoolClient;

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
