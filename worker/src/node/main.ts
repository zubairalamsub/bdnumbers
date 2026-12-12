// The API as a Node server: the same Hono app and batches the Worker ran, on Postgres, with the cron
// schedules run in-process. Configured by environment variables (see deploy/bdnumbers-api.env.example).
import { serve } from '@hono/node-server';
import { Cron } from 'croner';
import { DAILY_CRON, HOURLY_CRON } from '../cron';
import type { Env } from '../env';
import worker from '../index';
import { errorMessage } from '../lib/errors';
import { PgKv } from '../storage/kv';
import { createPool, poolClient } from '../storage/node-pg';
import { PgDb } from '../storage/pg';

const USER_AGENT = 'Mozilla/5.0 (compatible; bdnumbers/1.0; +https://bdrate.fyi)';
/** How long shutdown waits for a running batch or background task before exiting anyway. */
const SHUTDOWN_GRACE_MS = 120_000;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const optional = (name: string): string | undefined => process.env[name] || undefined;

const pool = createPool(required('DATABASE_URL'), Number(process.env.DATABASE_POOL_SIZE ?? 10));
pool.on('error', (err) => console.error(`postgres pool: ${errorMessage(err)}`));
const DB = new PgDb(poolClient(pool));

/** Work still running (batches, waitUntil tasks), so shutdown can let it finish. */
const pending = new Set<Promise<unknown>>();
function track(p: Promise<unknown>): void {
  const settled = p.catch((err) => console.error(`background task failed: ${errorMessage(err)}`)).finally(() => pending.delete(settled));
  pending.add(settled);
}

const ctx = {
  waitUntil: (p: Promise<unknown>) => track(p),
  passThroughOnException: () => {},
  props: {},
};

const env: Env = {
  DB,
  CACHE: new PgKv(DB),
  // Everything runs in this process (RUN_MODE inline), so nothing calls SELF; it is here for completeness.
  SELF: { fetch: async (input, init) => worker.fetch(new Request(input, init), env, ctx) },
  SITE_URL: process.env.SITE_URL ?? 'https://bdrate.fyi',
  USER_AGENT: process.env.USER_AGENT ?? USER_AGENT,
  RUN_MODE: 'inline',
  RETRY_DELAY_MS: optional('RETRY_DELAY_MS'),
  PHONE_CRAWL: optional('PHONE_CRAWL'),
  CRAWL_GAP_MS: optional('CRAWL_GAP_MS'),
  INGEST_TOKEN: optional('INGEST_TOKEN'),
  INTERNAL_TOKEN: optional('INTERNAL_TOKEN'),
  PAGES_DEPLOY_HOOK: optional('PAGES_DEPLOY_HOOK'),
  ONESIGNAL_APP_ID: optional('ONESIGNAL_APP_ID'),
  ONESIGNAL_KEY: optional('ONESIGNAL_KEY'),
  BUTTONDOWN_API_KEY: optional('BUTTONDOWN_API_KEY'),
  // No email sender on the VM yet: failure alerts are off (checkAlerts returns 'not-configured').
  ALERT_TO: optional('ALERT_TO'),
  ALERT_FROM: process.env.ALERT_FROM ?? 'alerts@bdrate.fyi',
};

const port = Number(process.env.PORT ?? 8787);
const hostname = process.env.HOST ?? '127.0.0.1';
/**
 * One journal line per request: method, path, status, time and the visitor's country (from
 * Cloudflare's header). No IP addresses, query strings or other headers: tokens travel in headers and stay out.
 * ACCESS_LOG=off turns it off.
 */
const accessLog = process.env.ACCESS_LOG !== 'off';
async function handle(req: Request): Promise<Response> {
  if (!accessLog) return worker.fetch(req, env, ctx);
  const start = performance.now();
  const path = new URL(req.url).pathname;
  try {
    const res = await worker.fetch(req, env, ctx);
    const ms = Math.round(performance.now() - start);
    console.log(`${req.method} ${path} ${res.status} ${ms}ms ${req.headers.get('cf-ipcountry') ?? '-'}`);
    return res;
  } catch (err) {
    console.log(`${req.method} ${path} 500 ${Math.round(performance.now() - start)}ms threw`);
    throw err;
  }
}

const server = serve({ fetch: handle, port, hostname }, (info) =>
  console.log(`bdnumbers API listening on http://${info.address}:${info.port}`),
);

// protect: a batch still running when its next time comes is skipped, not run twice at once.
const jobs =
  process.env.SCHEDULE === 'off'
    ? []
    : [DAILY_CRON, HOURLY_CRON].map(
        (cron) =>
          new Cron(cron, { timezone: 'UTC', protect: true }, async () => {
            const run = worker.scheduled({ cron }, env);
            track(run);
            await run;
          }),
      );
console.log(jobs.length > 0 ? `schedules: ${DAILY_CRON} and ${HOURLY_CRON} (UTC)` : 'schedules off (SCHEDULE=off)');

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: stopping`);
  for (const job of jobs) job.stop();
  server.close();
  const timeout = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_GRACE_MS).unref());
  await Promise.race([Promise.all(pending), timeout]);
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
