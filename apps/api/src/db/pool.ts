import pg from 'pg';
import { getEnv } from '../config/env.js';

const { Pool } = pg;

let defaultPool: pg.Pool | null = null;

/**
 * Creates a new PostgreSQL connection pool for the given connection string.
 */
export function createPool(connectionString: string): pg.Pool {
  return new Pool({ connectionString });
}

/**
 * Returns a lazily initialized singleton PostgreSQL pool configured from env.
 */
export function getPool(): pg.Pool {
  if (!defaultPool) {
    const env = getEnv();
    defaultPool = createPool(env.DATABASE_URL);
  }
  return defaultPool;
}
