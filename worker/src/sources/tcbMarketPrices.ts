import { TCB_ITEMS, TCB_LIST_URL } from '@bdnumbers/shared';
import { storedOn } from '../db';
import { ParseError } from '../lib/errors';
import { fetchBytes, fetchText } from '../lib/http';
import { readFirstSheet } from '../lib/xlsx';
import { checkDates, readOcrTable } from './tcbOcrParse';
import { parseTcbList, parseTcbSheet } from './tcbParse';
import type { Source } from './types';

export { parseTcbList, parseTcbSheet, type TcbFile, type TcbSheetResult } from './tcbParse';

/** Fewer items passing the OCR checks than this means the scan, or the OCR, went badly wrong. */
const MIN_OCR_ITEMS = 20;

export const tcbMarketPrices: Source = {
  key: 'tcbMarketPrices',
  cadence: 'daily',
  writeMode: 'upsert',
  async fetch(env, ctx) {
    const [latest] = parseTcbList(await fetchText(env, TCB_LIST_URL));
    if (latest!.kind === 'xlsx') {
      const result = parseTcbSheet(await readFirstSheet(await fetchBytes(env, latest!.url)));
      if (result.date !== latest!.date) ctx.warn(`TCB list says ${latest!.date}, sheet says ${result.date}`);
      if (result.unmatched.length > 0) ctx.warn(`TCB rows not in the catalog: ${result.unmatched.join('; ')}`);
      return result.points;
    }

    // A scanned PDF: OCR it (Node only; loaded here so the XLSX path never needs it), then keep only
    // the rows whose printed changes and past prices agree with each other and with what we stored.
    const { ocrTcbPdf } = await import('./tcbPdf');
    const rows = await ocrTcbPdf(new Uint8Array(await fetchBytes(env, latest!.url)));
    const keys = TCB_ITEMS.flatMap((i) => [`tcb_${i.id}_min`, `tcb_${i.id}_max`]);
    const stored = await storedOn(env.DB, keys, checkDates(latest!.date));
    const result = readOcrTable(rows, latest!.date, (key, date) => stored.get(`${key}|${date}`));
    if (result.accepted.length < MIN_OCR_ITEMS) {
      throw new ParseError(
        `TCB scan ${latest!.date}: only ${result.accepted.length} items passed the OCR checks (${rows.length} rows read)`,
      );
    }
    if (result.skipped.length > 0) ctx.warn(`TCB scan rows skipped: ${result.skipped.join('; ')}`);
    return result.points;
  },
};
