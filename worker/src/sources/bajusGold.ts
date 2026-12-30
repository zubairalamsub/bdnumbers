import { BAJUS_GOLD_URL, BHORI_GRAMS, KARAT_ORDER, dhakaDate, toIsoDate, type Karat, type Point } from '@bdnumbers/shared';
import { latestStored } from '../db';
import { ParseError, errorMessage, parseAmount } from '../lib/errors';
import { Extractor, describePage } from '../lib/html';
import { fetchText } from '../lib/http';
import { fetchBdPostMirror, fetchUnbMirror, type MirrorResult } from './bajusMirror';
import { assertKaratLadder, type Metal } from './metals';
import type { Source } from './types';

/**
 * Parse BAJUS's /gold-price page: `table.gold-table` and `table.silver-table`, one row per karat with a
 * "19,405 BDT/GRAM" price. Values are stored per bhori (per gram × 11.664, rounded to the taka); the
 * per-gram price is kept in meta. The point date is the effective date in the PDF link
 * ("…/Gold Price/22-Oct-2026.pdf"), falling back to today's Dhaka date.
 */
export async function parseBajus(html: string, today: string = dhakaDate()): Promise<Point[]> {
  const x = new Extractor();
  const gold = x.tables('table.gold-table');
  const silver = x.tables('table.silver-table');
  const links = x.attrs('.report-page-title a', 'href');
  await x.run(html);

  const pdfUrl = links.find((href) => /\.pdf$/i.test(href)) ?? null;
  const effectiveDate = pdfUrl ? dateFromPdfUrl(pdfUrl) : null;
  const date = effectiveDate ?? today;
  const meta = { source: 'bajus', effective_date: effectiveDate, pdf_url: pdfUrl };

  return [...metalPoints('gold', gold[0], date, meta, html), ...metalPoints('silver', silver[0], date, meta, html)];
}

function metalPoints(
  metal: Metal,
  table: string[][] | undefined,
  date: string,
  meta: Record<string, unknown>,
  html: string,
): Point[] {
  if (!table) throw new ParseError(`table.${metal}-table not found (${describePage(html)})`);
  const perGram = new Map<Karat, number>();
  for (const [label = '', , price = ''] of table) {
    const karat = karatOf(label, metal);
    if (!karat) continue;
    if (!/BDT\s*\/\s*GRAM/i.test(price)) {
      throw new ParseError(`${metal} ${karat}: expected a BDT/GRAM price, got "${price}"`);
    }
    perGram.set(karat, parseAmount(price, `${metal} ${karat}`));
  }
  assertKaratLadder(metal, perGram, 'BAJUS');
  return KARAT_ORDER.map((k) => ({
    series_key: `${metal}_${k}`,
    date,
    value: Math.round(perGram.get(k)! * BHORI_GRAMS),
    meta: { ...meta, per_gram: perGram.get(k)! },
  }));
}

/** "22 KARAT Gold" → '22k', "TRADITIONAL Silver" → 'traditional'; null if the label isn't for `metal`. */
export function karatOf(label: string, metal: Metal): Karat | null {
  if (!new RegExp(`\\b${metal}\\b`, 'i').test(label)) return null;
  if (/traditional/i.test(label)) return 'traditional';
  const m = /\b(22|21|18)\s*-?\s*(?:karat|carat|k)\b/i.exec(label);
  return m ? (`${m[1]}k` as Karat) : null;
}

function dateFromPdfUrl(href: string): string | null {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    // keep the raw href
  }
  const m = /(\d{1,2})-([A-Za-z]{3,9})-(\d{4})\.pdf$/i.exec(decoded);
  return m ? toIsoDate(m[3]!, m[2]!, m[1]!) : null;
}

const MIRROR_LABEL: Record<MirrorResult['mirror'], string> = { unb: 'UNB', bdpost: 'Bangladesh Post' };

const articleDate = (m: MirrorResult): string => m.points[0]?.date ?? '';

export const bajusGold: Source = {
  key: 'bajusGold',
  cadence: 'daily',
  writeMode: 'on-change',
  async fetch(env, ctx) {
    let primaryError: string;
    try {
      return await parseBajus(await fetchText(env, BAJUS_GOLD_URL));
    } catch (err) {
      primaryError = errorMessage(err);
    }
    // Two newspapers report BAJUS's changes, and either can be days late or leave silver out, so each
    // series takes the newest figure either of them gives.
    const settled = await Promise.allSettled([fetchUnbMirror(env), fetchBdPostMirror(env)]);
    const found = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failures = settled.flatMap((r) => (r.status === 'rejected' ? [errorMessage(r.reason)] : []));
    if (found.length === 0) throw new Error(`BAJUS: ${primaryError}; news mirrors: ${failures.join('; ')}`);
    const newest = new Map<string, { point: Point; mirror: MirrorResult }>();
    for (const mirror of found) {
      for (const point of mirror.points) {
        const best = newest.get(point.series_key);
        if (!best || point.date > best.point.date) newest.set(point.series_key, { point, mirror });
      }
    }
    // A news article older than what we already have confirms nothing: treat the run as failed so the
    // stored prices are flagged stale rather than shown as freshly checked.
    const stored = await latestStored(env.DB, [...newest.keys()]);
    const usable = [...newest.values()].filter(({ point }) => {
      const current = stored.get(point.series_key);
      return !current || point.date >= current.date;
    });
    if (usable.length === 0) {
      const storedDate = [...stored.values()][0]?.date;
      const articles = found.map((m) => `${MIRROR_LABEL[m.mirror]} article ${articleDate(m)}`).join(', ');
      throw new Error(`BAJUS: ${primaryError}; news mirrors have nothing newer (${articles}; stored ${storedDate})`);
    }
    const used = [...new Set(usable.map((u) => u.mirror))];
    ctx.warn(`BAJUS failed (${primaryError}); used ${used.map((m) => `${MIRROR_LABEL[m.mirror]} mirror ${m.url}`).join(' and ')}`);
    for (const failure of failures) ctx.warn(`other mirror failed: ${failure}`);
    for (const mirror of used) for (const warning of mirror.warnings) ctx.warn(warning);
    return usable.map((u) => u.point);
  },
};
