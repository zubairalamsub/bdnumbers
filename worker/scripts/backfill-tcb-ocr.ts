/**
 * One-off: read TCB's scanned daily price PDFs for a range of days, oldest first, the way the daily
 * run reads the newest one.
 *
 *   node --import tsx scripts/backfill-tcb-ocr.ts <from YYYY-MM-DD> <to YYYY-MM-DD> [--dry-run]
 *
 * Needs DATABASE_URL (to read the week- and month-ago prices the checks compare against), INGEST_TOKEN
 * and API_BASE (the API to post to; default http://127.0.0.1:8787). Runs where tesseract and djpeg are
 * installed, so on the VM. Oldest first, so each day's accepted prices are there for the checks of the
 * day a week later. Each day is posted as soon as it is read; re-running is safe (upsert).
 */
import { TCB_ITEMS, TCB_LIST_URL } from '@bdnumbers/shared';
import { storedOn } from '../src/db';
import { createPool, poolClient } from '../src/storage/node-pg';
import { PgDb } from '../src/storage/pg';
import { ocrTcbPdf } from '../src/sources/tcbPdf';
import { checkDates, readOcrTable } from '../src/sources/tcbOcrParse';
import { parseTcbList } from '../src/sources/tcbParse';

const USER_AGENT = 'Mozilla/5.0 (compatible; bdnumbers/1.0; +https://bdrate.fyi)';
const MIN_OCR_ITEMS = 20;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok) throw new Error(`GET ${url} returned HTTP ${res.status}`);
  return res;
}

async function main() {
  const [from, to] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const dryRun = process.argv.includes('--dry-run');
  if (!from || !to) throw new Error('usage: backfill-tcb-ocr.ts <from> <to> [--dry-run]');
  const api = process.env.API_BASE ?? 'http://127.0.0.1:8787';
  const token = dryRun ? '' : required('INGEST_TOKEN');
  const pool = createPool(required('DATABASE_URL'), 2);
  const db = new PgDb(poolClient(pool));

  const seen = new Set<string>();
  const files = parseTcbList(await (await get(`${TCB_LIST_URL}?page=1&page_size=60`)).text())
    .filter((f) => f.kind === 'pdf' && f.date >= from && f.date <= to)
    .filter((f) => !seen.has(f.date) && seen.add(f.date)) // the newest upload of a day wins
    .reverse();
  console.log(`${files.length} scanned days: ${files.map((f) => f.date).join(' ')}`);

  const keys = TCB_ITEMS.flatMap((i) => [`tcb_${i.id}_min`, `tcb_${i.id}_max`]);
  /** Prices accepted earlier in this run, so a dry run checks against them too. */
  const fresh = new Map<string, number>();
  let total = 0;
  for (const file of files) {
    const started = Date.now();
    try {
      const rows = await ocrTcbPdf(new Uint8Array(await (await get(file.url)).arrayBuffer()));
      const stored = await storedOn(db, keys, checkDates(file.date));
      const result = readOcrTable(rows, file.date, (key, date) => fresh.get(`${key}|${date}`) ?? stored.get(`${key}|${date}`));
      const secs = Math.round((Date.now() - started) / 1000);
      if (process.argv.includes('--verbose')) console.log(`  skipped: ${result.skipped.join('; ')}`);
      if (result.accepted.length < MIN_OCR_ITEMS) {
        console.warn(`${file.date}: skipped, only ${result.accepted.length} items passed (${rows.length} rows, ${secs}s)`);
        continue;
      }
      for (const p of result.points) fresh.set(`${p.series_key}|${p.date}`, p.value);
      console.log(`${file.date}: ${result.accepted.length} items, ${result.points.length} points, ${result.skipped.length} rows skipped (${secs}s)`);
      if (dryRun) continue;
      const res = await fetch(`${api}/api/ingest`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'tcb-ocr-backfill', mode: 'upsert', points: result.points }),
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`ingest HTTP ${res.status} ${body}`);
      total += result.points.length;
      console.log(`  ingest: ${body}`);
    } catch (err) {
      console.warn(`${file.date}: failed (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  console.log(`done: ${total} points posted`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
