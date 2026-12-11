import type { Db, Kv, KvPutOptions } from './types';

/** Key-value storage in the kv table (what Workers KV held: built JSON responses and small state). */
export class PgKv implements Kv {
  constructor(private readonly db: Db) {}

  get(key: string): Promise<string | null>;
  get<T>(key: string, type: 'json'): Promise<T | null>;
  async get<T>(key: string, type?: 'json'): Promise<string | T | null> {
    const row = await this.db
      .prepare('SELECT value FROM kv WHERE key = ?1 AND (expires_at IS NULL OR expires_at > ?2)')
      .bind(key, new Date().toISOString())
      .first<{ value: string }>();
    if (!row) return null;
    return type === 'json' ? (JSON.parse(row.value) as T) : row.value;
  }

  async put(key: string, value: string, options: KvPutOptions = {}): Promise<void> {
    const now = Date.now();
    const expiresAt = options.expirationTtl ? new Date(now + options.expirationTtl * 1000).toISOString() : null;
    const statements = [
      this.db
        .prepare(
          `INSERT INTO kv (key, value, expires_at) VALUES (?1, ?2, ?3)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
        )
        .bind(key, value, expiresAt),
    ];
    // Expired keys are cleared when another expiring key is written, so they never pile up.
    if (expiresAt) statements.push(this.db.prepare('DELETE FROM kv WHERE expires_at <= ?1').bind(new Date(now).toISOString()));
    await this.db.batch(statements);
  }

  async delete(key: string): Promise<void> {
    await this.db.prepare('DELETE FROM kv WHERE key = ?1').bind(key).run();
  }

  async list(): Promise<{ keys: Array<{ name: string }> }> {
    const { results } = await this.db.prepare('SELECT key FROM kv ORDER BY key').all<{ key: string }>();
    return { keys: results.map((r) => ({ name: r.key })) };
  }
}
