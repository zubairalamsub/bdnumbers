# Running the API on the VM

The API (`worker/`) runs as a Node service on an Ubuntu VM, with PostgreSQL on the same machine.
`api.bdrate.fyi` reaches it through a Cloudflare Tunnel, so the VM opens no inbound port: Postgres and the
app listen only on `127.0.0.1`. The site stays on Cloudflare Pages.

```
Cloudflare edge ─▶ tunnel (cloudflared, outbound) ─▶ 127.0.0.1:8787 bdnumbers-api ─▶ 127.0.0.1:5432 Postgres
                                                      └─ cron schedules in-process (croner, UTC)
```

| Piece | Where |
|---|---|
| Code | `/opt/bdnumbers` (owner `ubuntu`), run from `worker/` with `node --import tsx` |
| Service | `bdnumbers-api` ([`bdnumbers-api.service`](bdnumbers-api.service)), runs as the `bdnumbers` system user |
| Settings and secrets | `/etc/bdnumbers/api.env` (root, mode 600; see [`bdnumbers-api.env.example`](bdnumbers-api.env.example)) |
| Database | `bdnumbers`, owned by `postgres`; the app connects as `bdnumbers_app` (rows only, no schema changes) |
| Schema | [`worker/pg-migrations/`](../worker/pg-migrations), applied as `postgres` |
| Logs | `journalctl -u bdnumbers-api` |

## One-time setup

Done on 2026-12-11 on the Oracle VM (Ubuntu 22.04, PostgreSQL 14, Node 24 from NodeSource).

1. **PostgreSQL**: `apt install postgresql`, then `createdb bdnumbers` and an app role with DML rights only:
   ```sql
   CREATE ROLE bdnumbers_app LOGIN PASSWORD '…';
   REVOKE ALL ON DATABASE bdnumbers FROM PUBLIC;
   GRANT CONNECT, TEMPORARY ON DATABASE bdnumbers TO bdnumbers_app;
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   GRANT USAGE ON SCHEMA public TO bdnumbers_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bdnumbers_app;
   GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO bdnumbers_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bdnumbers_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO bdnumbers_app;
   ```
2. **Node 24** from NodeSource's apt repository (signing key fingerprint `6F71 F525 2828 41EE DAF8 51B4 2F59 B5F9 9B1B E0B4`), so it updates with the system:
   ```bash
   curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
   echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list
   sudo apt update && sudo apt install nodejs
   ```
3. **User, code and dependencies:**
   ```bash
   sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin bdnumbers
   sudo install -d -o ubuntu -g ubuntu /opt/bdnumbers
   git clone https://github.com/zubairalamsub/bdnumbers.git /opt/bdnumbers
   cd /opt/bdnumbers && npm ci -w worker --omit=dev
   ```
4. **Settings:** copy `deploy/bdnumbers-api.env.example` to `/etc/bdnumbers/api.env` (root, mode 600) and fill it in.
5. **Schema** (as the owner; the app role can't create tables):
   ```bash
   cd /opt/bdnumbers/worker
   sudo -u postgres env HOME=/tmp DATABASE_URL='postgresql:///bdnumbers?host=/var/run/postgresql' node --import tsx src/node/migrate.ts
   ```
6. **Service:**
   ```bash
   sudo cp /opt/bdnumbers/deploy/bdnumbers-api.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now bdnumbers-api
   curl -s http://127.0.0.1:8787/api/status.json | head -c 300
   ```

`deploy/extra-ca.pem` holds an intermediate certificate that tcb.gov.bd, bpc.gov.bd and nationalsavings.gov.bd
leave out of their TLS chain; the service passes it to Node with `NODE_EXTRA_CA_CERTS`. If another source
starts failing with `fetch failed` and `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, add that site's missing intermediate
(from the "CA Issuers" URL in its certificate) the same way.

## Copying the data from D1

Once, right before this server takes over, so nothing the Worker collected is lost. It uses
`tools/d1-to-postgres` (branch `claude/amazing-darwin-9ihh9h`): export D1 with wrangler, convert with `--replace`,
load as `postgres`. The load runs in one transaction and checks every table's row count. The export reads every
row, which counts toward D1's free daily read limit, so run it soon after 00:00 UTC.

The converter replaces only the nine data tables, so `kv` and `schema_migrations` stay. Afterwards rebuild the
cached responses with one batch each (`POST /internal/batch/daily`, `POST /internal/batch/hourly`, then
`POST /internal/phones/publish`).

## Cutover from the Worker

1. Copy the data (above). Set the secrets the Worker had (`INGEST_TOKEN`, `PAGES_DEPLOY_HOOK`, `ONESIGNAL_*`,
   `BUTTONDOWN_API_KEY`) in `/etc/bdnumbers/api.env`. Worker secrets can't be read back, so take them from where
   you keep them, or make new ones (a new `INGEST_TOKEN` must also go into the repo's `INGEST_TOKEN` Actions
   secret for `gold-relay.yml`; a new deploy hook comes from *Pages → Settings → Builds → Deploy hooks*).
2. Install `cloudflared` from Cloudflare's apt repository (`https://pkg.cloudflare.com/cloudflared`), then create
   the tunnel on the VM and install it as a service:
   ```bash
   cloudflared tunnel login                      # opens a Cloudflare authorisation link; pick bdrate.fyi
   cloudflared tunnel create bdnumbers-api
   sudo install -d /etc/cloudflared && sudo cp ~/.cloudflared/TUNNEL_ID.json /etc/cloudflared/   # TUNNEL_ID: see cloudflared tunnel list
   # /etc/cloudflared/config.yml from deploy/cloudflared-config.yml.example, with TUNNEL_ID replaced
   sudo cloudflared service install && sudo systemctl enable --now cloudflared
   ```
3. Move the hostname: remove the Worker's `api.bdrate.fyi` custom domain (*Workers & Pages → bdnumbers-api →
   Settings → Domains & Routes*), then `cloudflared tunnel route dns bdnumbers-api api.bdrate.fyi`. Requests fail
   for the minute between the two.
4. Stop the Worker's crons (*Settings → Triggers*, delete both), so the two never both crawl the shops or send
   pushes. Keep the Worker itself until the VM has run for a while; it is the rollback.
5. Set `SCHEDULE=on` (or delete the line) in `/etc/bdnumbers/api.env` and remove `PHONE_CRAWL=off`, then
   `sudo systemctl restart bdnumbers-api`.
6. Check `https://api.bdrate.fyi/api/status.json` after the next `:15` and the next 01:00 or 07:00 UTC batch.

**Edge cache:** a Cloudflare cache rule on the bdrate.fyi zone (*Caching → Cache Rules*, "API edge cache (not site
builds)") makes `api.bdrate.fyi/api/*` cacheable at the edge, so visitors get answers from the nearest Cloudflare
location (about 40 ms from Dhaka instead of about 330 ms from the VM). The edge follows the server's
`cache-control: max-age=300`, so new numbers can take up to 5 minutes to show. Requests with the user agent
`bdrate-site-build` skip it, so a site build right after a batch always reads fresh data.

**Rollback:** delete the tunnel's DNS record, add `api.bdrate.fyi` back to the Worker as a custom domain, and
restore its crons. D1 still has everything up to the cutover; copy anything newer back by hand if needed.

## Updating

```bash
cd /opt/bdnumbers && git pull && npm ci -w worker --omit=dev
sudo -u postgres env HOME=/tmp DATABASE_URL='postgresql:///bdnumbers?host=/var/run/postgresql' node --import tsx worker/src/node/migrate.ts
sudo systemctl restart bdnumbers-api    # waits up to 2 minutes for a running batch to finish
```

## Operations

- **Logs:** `journalctl -u bdnumbers-api -f`. Each batch logs one JSON summary line.
- **Run something now:** `POST /internal/run/<source>`, `/internal/batch/daily|hourly`,
  `/internal/phones/shop/<shop>`, `/internal/phones/publish`, with `authorization: Bearer $INTERNAL_TOKEN`
  (read it with `sudo grep INTERNAL_TOKEN /etc/bdnumbers/api.env`). From the VM: `http://127.0.0.1:8787`.
- **Memory:** the VM has about 1 GB; the service used about 90 MB after a daily batch, an hourly batch and a shop crawl.
- **Failure alert emails** are off: there is no email sender on the VM. Failures still show in
  `/api/status.json` and the logs.
- **Backups:** none yet. `pg_dump bdnumbers` (as `postgres`) to somewhere off the VM is the minimum.
