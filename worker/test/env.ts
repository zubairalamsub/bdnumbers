// The test environment: an in-memory Postgres (PGlite) with pg-migrations applied, behind the same Env the
// server builds in src/node/main.ts. Each test file gets its own database (vitest isolates files).
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { Env } from '../src/env';
import worker from '../src/index';
import { PgKv } from '../src/storage/kv';
import { migrate } from '../src/storage/migrate';
import { PgDb, TYPE_PARSERS } from '../src/storage/pg';
import type { SqlClient } from '../src/storage/types';

function clientOf(db: PGlite | Transaction, inTransaction: boolean): SqlClient {
  return {
    async query(text, params) {
      const res = await db.query<Record<string, unknown>>(text, params as unknown[]);
      return { rows: res.rows, rowCount: res.affectedRows ?? 0 };
    },
    async exec(sql) {
      await db.exec(sql);
    },
    async transaction(fn) {
      if (inTransaction) return fn(this);
      return (db as PGlite).transaction((tx) => fn(clientOf(tx, true)));
    },
  };
}

const pglite = await PGlite.create({ parsers: TYPE_PARSERS });
const client = clientOf(pglite, false);
await migrate(client);
const DB = new PgDb(client);

export interface TestContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: Record<string, never>;
}

/** Collects waitUntil promises so a test can wait for a request's background work. */
export function createExecutionContext(): TestContext & { promises: Promise<unknown>[] } {
  const promises: Promise<unknown>[] = [];
  return { promises, waitUntil: (p) => void promises.push(p), passThroughOnException: () => {}, props: {} };
}

export async function waitOnExecutionContext(ctx: { promises: Promise<unknown>[] }): Promise<void> {
  await Promise.all(ctx.promises);
}

export function createScheduledController(options: { cron: string }): { cron: string } {
  return { cron: options.cron };
}

export const env: Env = {
  DB,
  CACHE: new PgKv(DB),
  SELF: {
    fetch: async (input, init) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(input, init), env, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    },
  },
  SITE_URL: 'https://bdrate.fyi',
  USER_AGENT: 'Mozilla/5.0 (compatible; bdnumbers/1.0; +https://bdrate.fyi)',
  ALERT_FROM: 'alerts@bdrate.fyi',
  // Run sources in-process; the fan-out path is tested with a stubbed SELF.
  RUN_MODE: 'inline',
  RETRY_DELAY_MS: '0',
  // The phone crawl is tested on its own (phones.test.ts); batch tests leave the shops alone.
  PHONE_CRAWL: 'off',
  CRAWL_GAP_MS: '0',
  INGEST_TOKEN: 'test-ingest-token',
  INTERNAL_TOKEN: 'test-internal-token',
  PAGES_DEPLOY_HOOK: 'https://deploy-hook.test/hook',
  // Optional services start off; tests that need them add keys.
  ONESIGNAL_APP_ID: '',
  ONESIGNAL_KEY: '',
  BUTTONDOWN_API_KEY: '',
  ALERT_TO: '',
};
