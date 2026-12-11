import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { getPool } from './pool.js';
import { logError, logInfo } from '../lib/logger.js';

async function resolveMigrationsDir(): Promise<string> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const localMigrationsDir = path.resolve(currentDir, 'migrations');

  try {
    await fs.access(localMigrationsDir);
    return localMigrationsDir;
  } catch {
    // Fallback when running compiled code without copied assets
    const srcMigrationsDir = path.resolve(currentDir, '../../src/db/migrations');
    await fs.access(srcMigrationsDir);
    return srcMigrationsDir;
  }
}

/**
 * Ensures schema_migrations exists and applies any unapplied .sql files in
 * lexical order inside individual transactions.
 */
export async function runMigrations(pool: pg.Pool): Promise<string[]> {
  const migrationsDir = await resolveMigrationsDir();
  const entries = await fs.readdir(migrationsDir);
  const sqlFiles = entries.filter((name) => name.endsWith('.sql')).sort();

  const client = await pool.connect();
  const appliedNow: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingResult = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    );
    const appliedSet = new Set(existingResult.rows.map((row) => row.filename));

    for (const filename of sqlFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }

      const filePath = path.join(migrationsDir, filename);
      const sql = await fs.readFile(filePath, 'utf8');

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [filename],
        );
        await client.query('COMMIT');
        appliedNow.push(filename);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
  }

  return appliedNow;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const pool = getPool();
  runMigrations(pool)
    .then((applied) => {
      logInfo('db.migrations_complete', { appliedCount: applied.length });
      return pool.end();
    })
    .catch((err: unknown) => {
      const errorName = err instanceof Error ? err.name : 'UnknownError';
      logError('db.migration_failed', { errorName });
      void pool.end().finally(() => {
        process.exit(1);
      });
    });
}
