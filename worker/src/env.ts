import type { Db, Kv } from './storage/types';

/** Calls this app's own routes (formerly a Workers service binding); used only when RUN_MODE is "fanout". */
export interface SelfFetcher {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

/** A rate limiter shaped like the Workers binding; none on Node, so ingest uses its in-memory limiter. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Sends a raw MIME message (formerly Cloudflare's send_email binding). Unset: alerts are off. */
export interface EmailSender {
  send(message: { from: string; to: string; raw: string }): Promise<void>;
}

export interface Env {
  DB: Db;
  CACHE: Kv;
  SELF: SelfFetcher;
  INGEST_LIMITER?: RateLimiter;

  SITE_URL: string;
  USER_AGENT: string;
  /** "inline" (the Node server and tests: everything in this process) or "fanout" (calls through SELF). */
  RUN_MODE: string;
  /** Wait before the single retry of a failed source fetch; default 3000. Tests set 0. */
  RETRY_DELAY_MS?: string;
  /** "off" stops the hourly phone shop crawl (and the daily phone snapshot); anything else leaves it on. */
  PHONE_CRAWL?: string;
  /** Pause between a shop's pages in the phone crawl, ms; default 1500. Tests set 0. */
  CRAWL_GAP_MS?: string;

  INGEST_TOKEN?: string;
  INTERNAL_TOKEN?: string;
  PAGES_DEPLOY_HOOK?: string;
  /** OneSignal app ID and REST API key: web push on changes (free plan). Unset: pushes are skipped. */
  ONESIGNAL_APP_ID?: string;
  ONESIGNAL_KEY?: string;
  /** Buttondown API key: the daily email digest (free plan). Unset: the digest is skipped. */
  BUTTONDOWN_API_KEY?: string;
  /** Failure alerts by email: a sender, the recipient and the from address. Unset: no alerts. */
  ALERT_EMAIL?: EmailSender;
  ALERT_TO?: string;
  ALERT_FROM?: string;
}

export type AppEnv = { Bindings: Env };
