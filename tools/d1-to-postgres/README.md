# D1 → PostgreSQL copy

Copies every row of the `bdnumbers` D1 database into PostgreSQL. It's a one-off snapshot: the Worker
keeps using D1, so rows written after the export stay only in D1 until you copy again.

- `schema.sql`: the nine tables, matching `worker/migrations/`. Columns keep D1's types (text, double
  precision, bigint, with 0/1 flags as integers), except `points.meta`, which becomes `jsonb`.
- `convert.mjs`: turns a D1 export into one SQL file holding the schema, the data (`COPY`), the
  `runs.id` sequence and a row-count check. It has no dependencies and needs Node 22.13+.

## Schema only (empty tables)

To create the same tables without copying any data, run `schema.sql` on its own:

```bash
psql "postgresql://USER@HOST:5432/bdnumbers" -v ON_ERROR_STOP=1 -1 -f tools/d1-to-postgres/schema.sql
```

`-1` runs it in one transaction, so a failure leaves nothing half-created.

## Steps (schema and data)

1. Export D1 (from `worker/`, logged in with `npx wrangler login`):

   ```bash
   npx wrangler d1 export bdnumbers --remote --output ../bdnumbers-d1.sql
   ```

   The export reads every row, which counts toward the free plan's daily read limit (that limit
   resets at 00:00 UTC). D1 may hold back other queries while an export runs.

2. Convert (from the repo root):

   ```bash
   node tools/d1-to-postgres/convert.mjs bdnumbers-d1.sql --out bdnumbers-postgres.sql
   ```

   It prints each table's row count. It stops if the export's tables or columns differ from
   `schema.sql`, for example after a new migration: update `schema.sql` to match, then run it again.

3. Load into Postgres. Create the database first (`createdb bdnumbers`), then either run psql from
   your PC, if it can reach the server:

   ```bash
   psql "postgresql://USER@HOST:5432/bdnumbers" -v ON_ERROR_STOP=1 -f bdnumbers-postgres.sql
   ```

   or copy the file to the server and load it there:

   ```bash
   scp bdnumbers-postgres.sql USER@HOST:
   ssh USER@HOST 'psql -d bdnumbers -v ON_ERROR_STOP=1 -f bdnumbers-postgres.sql'
   ```

   Everything runs in one transaction and ends with
   `NOTICE: bdnumbers: all row counts match the D1 export`. If anything fails, nothing is kept.

The file creates the tables, so loading it again into the same database fails without changing
anything. To replace an earlier copy, convert with `--replace`: that drops these nine tables (and no
others) before loading.
