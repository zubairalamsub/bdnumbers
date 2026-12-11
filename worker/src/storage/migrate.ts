import { readdir, readFile } from 'node:fs/promises';
import type { SqlClient } from './types';

export const MIGRATIONS_DIR = new URL('../../pg-migrations/', import.meta.url);

/**
 * Apply every pg-migrations/*.sql not yet recorded in schema_migrations, in name order, each in its own
 * transaction. Run as the database owner: the app's own role can't create tables.
 */
export async function migrate(client: SqlClient, dir: URL = MIGRATIONS_DIR): Promise<string[]> {
  await client.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at text NOT NULL)');
  const { rows } = await client.query('SELECT name FROM schema_migrations', []);
  const done = new Set(rows.map((r) => r.name as string));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(new URL(file, dir), 'utf8');
    await client.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)', [file, new Date().toISOString()]);
    });
    applied.push(file);
  }
  return applied;
}
