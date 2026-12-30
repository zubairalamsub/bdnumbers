// Turns the OCR'd cells of TCB's scanned daily price list into points. OCR misreads digits, so a row is
// stored only when the sheet checks itself: TCB prints each item's price today, a week ago, a month ago
// and a year ago, plus the monthly and yearly change in percent. A row needs at least two of these
// checks to pass and none to fail:
//   - the monthly change equals the change from the month-ago prices to today's (both averaged);
//   - the yearly change equals the change from the year-ago prices to today's;
//   - the week-ago prices equal what we stored for that date;
//   - the month-ago prices equal what we stored for that date;
//   - for items in the "price changed this week" table under the main one: that table repeats today's
//     and the week-ago prices, and its change % equals the change from the week-ago prices to today's.
// Fine and medium rice, now printed as two rows each, are built from their halves (TCB_COMBINED).
// Pure code: the OCR itself is in tcbPdf.ts.
import { TCB_COMBINED, TCB_ITEMS, TCB_SHEET_ALIASES, addDays, type Point, type TcbItem } from '@bdnumbers/shared';
import { combineHalves } from './tcbParse';

/** Table columns: name, unit, then min/max pairs and change percentages. */
const COL = {
  name: 0,
  unit: 1,
  todayMin: 2,
  todayMax: 3,
  weekMin: 4,
  weekMax: 5,
  monthMin: 6,
  monthMax: 7,
  monthPct: 8,
  yearMin: 9,
  yearMax: 10,
  yearPct: 11,
} as const;


/**
 * Items whose one sheet row TCB has split in two (TCB_COMBINED): no row matches them; their range is
 * built from the halves.
 */
const SPLIT_ROWS = new Set(Object.keys(TCB_COMBINED));

/** Looks up a stored price: series key and date → value, or undefined if nothing is stored. */
export type StoredPrice = (seriesKey: string, date: string) => number | undefined;

export interface OcrResult {
  points: Point[];
  /** Item ids stored. */
  accepted: string[];
  /** Rows that matched an item but failed the checks, as "name: reason". */
  skipped: string[];
}

const BENGALI_DIGIT = /[০-৯]/g;

/** Latin digits; OCR reads Bengali ৪ as a Latin 8, which is the same shape. */
function latinDigits(s: string): string {
  return s.replace(/8/g, '4').replace(BENGALI_DIGIT, (d) => String(d.charCodeAt(0) - 0x09e6));
}

/**
 * The values an OCR'd price cell may stand for, most literal first; [] if it holds no number. A
 * thousands comma is often read as a ১ or ৯ ("১,৭০০" → "১৯৭০০"), so a 5+ digit reading with a 1 or 9
 * where the comma goes also offers the reading without it.
 */
export function priceCandidates(cell: string): number[] {
  const digits = latinDigits(cell).replace(/[^0-9]/g, '');
  if (digits.length === 0 || digits.length > 7) return [];
  const out = [Number(digits)];
  const comma = digits.length - 4;
  if (digits.length >= 5 && (digits[comma] === '1' || digits[comma] === '9')) {
    out.push(Number(digits.slice(0, comma) + digits.slice(comma + 1)));
  }
  return out.filter((v) => v > 0);
}

/**
 * A change-percent cell ("(+)৬.২৫", "(-)৭.৮৪", "(+).০০") as its size, ignoring the sign, which OCR
 * often loses. A colon or dash read for the decimal point is accepted. Null for "#DIV/0!" or noise.
 */
export function parsePercent(cell: string): number | null {
  if (/DIV/i.test(cell)) return null;
  const body = latinDigits(cell)
    .replace(/^[^)]{0,3}\)/, '') // the "(+)" / "(-)" prefix, however it was read ("৮)", "0০)")
    .replace(/[^0-9.:\-]/g, '')
    .replace(/[:\-]/g, '.')
    .replace(/\.{2,}/g, '.');
  const m = /(?:^|\.)(\d{0,3})\.(\d{2})$/.exec(body);
  return m ? Number(`${m[1] || '0'}.${m[2]}`) : null;
}

const normName = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[\u200c\u200d]/g, '')
    .replace(BENGALI_DIGIT, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[\s()[\]{}|,./\\:;'"_\-!?]/g, '');

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const x = [...a];
  const y = [...b];
  if (x.length === 0 || y.length === 0) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[y.length]! / Math.max(x.length, y.length);
}

/** Catalog items an OCR'd name and unit may be, best match first (score ≥ 0.6). */
export function candidateItems(name: string, unit: string): TcbItem[] {
  const n = normName(name);
  const u = normName(unit);
  if (n.length === 0) return [];
  return TCB_ITEMS.filter((item) => !SPLIT_ROWS.has(item.id)).map((item) => {
    const names = [item.sheet[0], ...(TCB_SHEET_ALIASES[item.id] ?? [])];
    const nameScore = Math.max(...names.map((s) => similarity(n, normName(s))));
    return { item, score: nameScore * 0.7 + similarity(u, normName(item.sheet[1])) * 0.3 };
  })
    .filter((m) => m.score >= 0.6)
    .sort((a, b) => b.score - a.score)
    .map((m) => m.item);
}

/** Same day of the month a month (or a year) earlier, or null when that day doesn't exist. */
function monthsBefore(date: string, months: number): string | null {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${iso}T00:00:00Z`).getUTCDate() === d ? iso : null;
}

/** The dates whose stored prices the checks compare against: a week and a month before `date`. */
export function checkDates(date: string): string[] {
  return [addDays(date, -7), monthsBefore(date, 1)].filter((d): d is string => d !== null);
}

const avg = (pair: readonly [number, number]) => (pair[0] + pair[1]) / 2;
const changePct = (now: readonly [number, number], then: readonly [number, number]) =>
  Math.round((Math.abs(avg(now) - avg(then)) / avg(then)) * 10_000) / 100;

type Check = 'pass' | 'fail' | 'n/a';

/**
 * Cells of a row in the "price changed this week" table under the main one: name, unit, today's
 * min/max, week-ago min/max, change %. It lists only items whose price moved.
 */
const SUM = { todayMin: 2, todayMax: 3, weekMin: 4, weekMax: 5, pct: 6 } as const;

interface Reading {
  today: [number, number];
  checks: Check[];
}

/** Every reading of a row (one per combination of candidate values) that the checks accept. */
function acceptedReadings(
  cells: string[],
  item: TcbItem,
  date: string,
  stored: StoredPrice,
  summary?: string[],
): Reading[] {
  const inRange = (v: number) => v >= item.ref / 5 && v <= item.ref * 5;
  const cand = (col: number) => priceCandidates(cells[col] ?? '').filter(inRange);
  const pairs = (minCol: number, maxCol: number): ([number, number] | null)[] => {
    const lows = cand(minCol);
    const highs = cand(maxCol);
    const out: [number, number][] = [];
    for (const lo of lows) for (const hi of highs) if (lo <= hi) out.push([lo, hi]);
    return out.length > 0 ? out : [null];
  };

  const monthPct = parsePercent(cells[COL.monthPct] ?? '');
  const yearPct = parsePercent(cells[COL.yearPct] ?? '');
  const [weekDate, monthDate] = [addDays(date, -7), monthsBefore(date, 1)];
  const storedPair = (d: string | null): [number, number] | null => {
    if (!d) return null;
    const lo = stored(`tcb_${item.id}_min`, d);
    const hi = stored(`tcb_${item.id}_max`, d);
    return lo !== undefined && hi !== undefined ? [lo, hi] : null;
  };
  const weekStored = storedPair(weekDate);
  const monthStored = storedPair(monthDate);
  const pairsOf = (row: string[], minCol: number, maxCol: number) => {
    const out: [number, number][] = [];
    for (const lo of priceCandidates(row[minCol] ?? '').filter(inRange))
      for (const hi of priceCandidates(row[maxCol] ?? '').filter(inRange)) if (lo <= hi) out.push([lo, hi]);
    return out;
  };
  const sumToday = summary ? pairsOf(summary, SUM.todayMin, SUM.todayMax) : [];
  const sumWeek = summary ? pairsOf(summary, SUM.weekMin, SUM.weekMax) : [];
  const sumPct = summary ? parsePercent(summary[SUM.pct] ?? '') : null;

  const out: Reading[] = [];
  for (const today of pairs(COL.todayMin, COL.todayMax)) {
    if (!today) continue;
    for (const week of pairs(COL.weekMin, COL.weekMax)) {
      for (const month of pairs(COL.monthMin, COL.monthMax)) {
        for (const year of pairs(COL.yearMin, COL.yearMax)) {
          const pct = (then: [number, number] | null, printed: number | null): Check =>
            then && printed !== null ? (Math.abs(changePct(today, then) - printed) <= 0.011 ? 'pass' : 'fail') : 'n/a';
          const same = (read: [number, number] | null, kept: [number, number] | null): Check =>
            read && kept ? (read[0] === kept[0] && read[1] === kept[1] ? 'pass' : 'fail') : 'n/a';
          // The change table repeats today's and the week-ago prices: a second reading of the same numbers.
          const has = (list: [number, number][], p: [number, number] | null) =>
            list.some((q) => p !== null && q[0] === p[0] && q[1] === p[1]);
          const repeated: Check =
            sumToday.length === 0 || sumWeek.length === 0 ? 'n/a' : has(sumToday, today) && has(sumWeek, week) ? 'pass' : 'fail';
          const checks = [
            pct(month, monthPct),
            pct(year, yearPct),
            same(week, weekStored),
            same(month, monthStored),
            repeated,
            pct(week, sumPct),
          ];
          if (!checks.includes('fail') && checks.filter((c) => c === 'pass').length >= 2) out.push({ today, checks });
        }
      }
    }
  }
  return out;
}

/**
 * Points from the OCR'd rows of one day's sheet. Each catalog item is taken from the first row that
 * matches it and passes the checks; a row whose readings disagree about today's prices is skipped.
 * Reading stops at the list of surveyed markets that follows the table.
 */
export function readOcrTable(rows: string[][], date: string, stored: StoredPrice): OcrResult {
  const points: Point[] = [];
  const accepted = new Set<string>();
  const skipped: string[] = [];
  const end = rows.findIndex((cells) => MARKETS_ROW.test(cells.join(' ')));
  const summaries = end < 0 ? new Map<string, string[]>() : changeTable(rows.slice(end + 1));
  for (const cells of end < 0 ? rows : rows.slice(0, end)) {
    const name = cells[COL.name] ?? '';
    if (cells.length < 12) continue;
    const items = candidateItems(name, cells[COL.unit] ?? '').filter((i) => !accepted.has(i.id));
    if (items.length === 0) continue;

    let reason = 'checks failed';
    for (const item of items) {
      const readings = acceptedReadings(cells, item, date, stored, summaries.get(item.id));
      const todays = new Set(readings.map((r) => r.today.join('-')));
      if (todays.size === 1) {
        const [min, max] = readings[0]!.today;
        const meta = { method: 'ocr', checks: readings[0]!.checks.filter((c) => c === 'pass').length };
        points.push({ series_key: `tcb_${item.id}_min`, date, value: min, meta });
        points.push({ series_key: `tcb_${item.id}_max`, date, value: max, meta });
        accepted.add(item.id);
        reason = '';
        break;
      }
      if (todays.size > 1) reason = 'ambiguous reading';
    }
    if (reason) skipped.push(`${name}: ${reason}`);
  }
  return { points: [...points, ...combineHalves(points)], accepted: [...accepted], skipped };
}

/** The row naming the surveyed markets, which ends the main table. */
const MARKETS_ROW = /সংগ্রহ|বাজার\s*সমূহ/;

/**
 * Rows of the "price changed this week" table, by the item each names: those with four prices and a
 * change %. An item named twice is dropped, as is a row whose name matches no item.
 */
function changeTable(rows: string[][]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const twice = new Set<string>();
  for (const cells of rows) {
    if (parsePercent(cells[SUM.pct] ?? '') === null) continue;
    const prices = [SUM.todayMin, SUM.todayMax, SUM.weekMin, SUM.weekMax].map((c) => priceCandidates(cells[c] ?? ''));
    if (prices.some((p) => p.length === 0)) continue;
    const item = candidateItems(cells[COL.name] ?? '', cells[COL.unit] ?? '')[0];
    if (!item) continue;
    if (out.has(item.id)) twice.add(item.id);
    out.set(item.id, cells);
  }
  for (const id of twice) out.delete(id);
  return out;
}
