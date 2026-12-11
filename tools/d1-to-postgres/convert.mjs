#!/usr/bin/env node
/**
 * Turn a D1 export into one SQL file that recreates the bdnumbers tables in PostgreSQL and loads
 * every row. No dependencies: it reads the export with Node's built-in SQLite (Node 22.13+).
 *
 *   npx wrangler d1 export bdnumbers --remote --output bdnumbers-d1.sql   (from worker/)
 *   node tools/d1-to-postgres/convert.mjs worker/bdnumbers-d1.sql --out bdnumbers-postgres.sql
 *   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f bdnumbers-postgres.sql
 *
 * The input may also be a .sqlite file (a local D1 database). The output runs in one transaction:
 * schema, data (COPY), the runs.id sequence, then a row-count check; if anything fails, nothing
 * is kept. It creates the tables, so it stops if they already exist; --replace drops these nine
 * tables first (and only these).
 */
import { createWriteStream, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  console.error(
    `node:sqlite is not available in Node ${process.version}. Use Node 22.13 or newer, ` +
      'or run with --experimental-sqlite on Node 22.5-22.12.',
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { input: undefined, out: 'bdnumbers-postgres.sql', replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') args.out = argv[++i];
    else if (a === '--replace') args.replace = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else args.input = a;
  }
  if (!args.input) {
    throw new Error('usage: convert.mjs <d1-export.sql | database.sqlite> [--out file.sql] [--replace]');
  }
  return args;
}

/** Tables, in schema.sql order, with each column's name and Postgres type. */
function readSchema(sql) {
  const tables = [];
  for (const m of sql.matchAll(/CREATE TABLE (\w+) \(\n([\s\S]*?)\n\);/g)) {
    const columns = [];
    for (const line of m[2].split('\n')) {
      const col = line.match(/^\s+(\w+)\s+(double precision|\w+)/);
      if (col && col[1] !== 'PRIMARY') columns.push({ name: col[1], type: col[2] });
    }
    tables.push({ name: m[1], columns });
  }
  return tables;
}

function openSource(path) {
  if (/\.(sqlite3?|db)$/i.test(path)) return new DatabaseSync(path, { readOnly: true });
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(path, 'utf8'));
  return db;
}

/** One value in COPY's text format. */
function copyValue(value, column, table) {
  if (value === null || value === undefined) return '\\N';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (column.type === 'bigint' && !Number.isInteger(value)) {
      throw new Error(`${table}.${column.name}: ${value} is not an integer`);
    }
    return String(value);
  }
  if (typeof value === 'string') {
    return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  }
  throw new Error(`${table}.${column.name}: unsupported value of type ${typeof value}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const schemaSql = readFileSync(join(here, 'schema.sql'), 'utf8');
  const tables = readSchema(schemaSql);
  const db = openSource(args.input);

  // The export must have exactly the columns schema.sql expects, or the schema has moved on.
  const problems = [];
  for (const t of tables) {
    const found = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(t.name).map((r) => r.name);
    if (found.length === 0) problems.push(`table ${t.name} is missing from the export`);
    const want = t.columns.map((c) => c.name);
    const missing = want.filter((c) => !found.includes(c));
    const extra = found.filter((c) => !want.includes(c));
    if (found.length && (missing.length || extra.length)) {
      problems.push(`${t.name}: missing [${missing.join(', ')}], unexpected [${extra.join(', ')}]`);
    }
  }
  const known = new Set([...tables.map((t) => t.name), 'd1_migrations', 'sqlite_sequence']);
  const others = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`)
    .all()
    .map((r) => r.name)
    .filter((n) => !known.has(n));
  if (others.length) problems.push(`tables not in schema.sql: ${others.join(', ')}`);
  if (problems.length) {
    throw new Error(`the export does not match schema.sql:\n  ${problems.join('\n  ')}`);
  }

  const out = createWriteStream(args.out);
  const write = async (s) => {
    if (!out.write(s)) await once(out, 'drain');
  };

  await write(`-- bdnumbers data from D1, made by tools/d1-to-postgres/convert.mjs on ${new Date().toISOString()}\n`);
  await write(`-- Run with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ${args.out}\n\n`);
  await write('\\set ON_ERROR_STOP on\nBEGIN;\nSET client_encoding = \'UTF8\';\n\n');
  if (args.replace) {
    await write(`DROP TABLE IF EXISTS ${tables.map((t) => t.name).join(', ')};\n\n`);
  }
  await write(schemaSql + '\n');

  const counts = {};
  for (const t of tables) {
    const cols = t.columns.map((c) => c.name);
    const stmt = db.prepare(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM "${t.name}" ORDER BY rowid`);
    stmt.setReadBigInts(true);
    await write(`COPY ${t.name} (${cols.join(', ')}) FROM stdin;\n`);
    let n = 0;
    for (const row of stmt.iterate()) {
      await write(t.columns.map((c) => copyValue(row[c.name], c, t.name)).join('\t') + '\n');
      n++;
    }
    await write('\\.\n\n');
    counts[t.name] = n;
  }

  // New runs rows continue after the copied ids.
  await write(
    "SELECT setval(pg_get_serial_sequence('runs', 'id'), COALESCE((SELECT max(id) FROM runs), 0) + 1, false);\n\n",
  );

  await write('DO $$\nBEGIN\n');
  for (const [name, n] of Object.entries(counts)) {
    await write(
      `  IF (SELECT count(*) FROM ${name}) <> ${n} THEN RAISE EXCEPTION '${name}: expected ${n} rows'; END IF;\n`,
    );
  }
  await write("  RAISE NOTICE 'bdnumbers: all row counts match the D1 export';\nEND\n$$;\n\nCOMMIT;\n");
  out.end();
  await once(out, 'finish');

  console.log(`wrote ${args.out}`);
  for (const [name, n] of Object.entries(counts)) console.log(`  ${name.padEnd(17)} ${n}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
