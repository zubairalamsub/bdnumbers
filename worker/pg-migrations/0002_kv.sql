-- What Workers KV held: built API responses (latest.json, phones.json, …) and small state (open alerts,
-- digest sent, cache version). expires_at is ISO text like every other time here; NULL never expires.
CREATE TABLE IF NOT EXISTS kv (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  expires_at text
);
