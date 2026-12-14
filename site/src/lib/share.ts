// The daily share card: a handful of headline numbers as one tall image and a caption, made to be posted
// by hand on Facebook each morning. What it says is decided here; drawing lives in og.ts (build-time only).
import {
  addDays,
  defaultDigits,
  dhakaDate,
  formatDate,
  formatNumber,
  formatSeriesValue,
  formatShortDate,
  fractionDigits,
  type Category,
  type Lang,
  type LatestEntry,
  type LatestResponse,
} from '@bdnumbers/shared';
import { SITE_URL } from '../config';
import { STRINGS, localePath } from '../i18n';
import { CURRENCY_PAGES } from './currencies';
import { direction, type Direction } from './view';

export interface ShareRow {
  key: string;
  /** Opens the caption line. */
  emoji: string;
  label: string;
  /** "১২৪.৭৫ টাকা", "5,628.17". */
  value: string;
  /** What the value is of and who says so: "প্রতি ভরি · বাজুস". */
  note: string;
  /** Short unit for the caption line, "/ভরি", or empty. */
  per: string;
  /** The latest move, only when it is fresh; a move from last week would read as today's. */
  change: { dir: Exclude<Direction, 'flat'>; amount: string } | null;
  /** In place of a move: "অপরিবর্তিত", or "৫ ডিসেম্বর থেকে" for a number set a while ago. */
  status: string;
}

export interface ShareCard {
  title: string;
  /** The Dhaka date the numbers were put together. */
  date: string;
  dateText: string;
  rows: ShareRow[];
  sources: string;
  footer: string;
  /** Names of the numbers left off because their source has gone quiet. */
  leftOut: string[];
}

interface RowDef {
  key: string;
  emoji: string;
  bn: string;
  en: string;
  noteBn: string;
  noteEn: string;
  perBn?: string;
  perEn?: string;
  /** Plain number, not an amount of taka (an index). */
  plain?: boolean;
  /** Derived from the dollar rate over a fixed peg, like the currency page does. */
  perUsd?: number;
}

const SAR = CURRENCY_PAGES.find((c) => c.code === 'sar');

/** The numbers on the card, in order. Six fit the image; a seventh needs the layout in og.ts reworked. */
const ROWS: readonly RowDef[] = [
  { key: 'usd_bdt_avg', emoji: '💵', bn: 'ডলার', en: 'US dollar', noteBn: 'বাংলাদেশ ব্যাংক', noteEn: 'Bangladesh Bank' },
  ...(SAR?.peg
    ? [{ key: 'usd_bdt_avg', emoji: '🇸🇦', bn: SAR.bn, en: 'Saudi riyal', noteBn: 'ডলারের রেট থেকে', noteEn: 'From the dollar rate', perUsd: SAR.peg.perUsd }]
    : []),
  { key: 'gold_22k', emoji: '🥇', bn: 'সোনা · ২২ ক্যারেট', en: 'Gold · 22 carat', noteBn: 'প্রতি ভরি · বাজুস', noteEn: 'Per bhori · BAJUS', perBn: '/ভরি', perEn: '/bhori' },
  { key: 'silver_22k', emoji: '🥈', bn: 'রুপা · ২২ ক্যারেট', en: 'Silver · 22 carat', noteBn: 'প্রতি ভরি · বাজুস', noteEn: 'Per bhori · BAJUS', perBn: '/ভরি', perEn: '/bhori' },
  { key: 'lpg_12kg', emoji: '🔥', bn: 'এলপিজি · ১২ কেজি', en: 'LPG · 12 kg', noteBn: 'সিলিন্ডার · বিইআরসি', noteEn: 'Cylinder · BERC' },
  { key: 'dse_dsex', emoji: '📈', bn: 'ডিএসইএক্স', en: 'DSEX', noteBn: 'ঢাকা স্টক এক্সচেঞ্জ', noteEn: 'Dhaka Stock Exchange', plain: true },
];

/** A move counts as today's when its number is dated today or yesterday (most sources publish a day behind). */
const isFresh = (entry: LatestEntry, cardDate: string) => entry.date.slice(0, 10) >= addDays(cardDate, -1);

export function shareCard(lang: Lang, latest: LatestResponse): ShareCard {
  const bn = lang === 'bn';
  const digits = defaultDigits(lang);
  const s = STRINGS[lang];
  const date = dhakaDate(new Date(latest.generated_at));
  const taka = (n: string) => (bn ? `${n} টাকা` : `Tk ${n}`);
  const leftOut: string[] = [];

  const rows = ROWS.flatMap((def): ShareRow[] => {
    const label = bn ? def.bn : def.en;
    const entry = latest.series.find((e) => e.key === def.key);
    // A number whose source has gone quiet does not belong in a post that says "today".
    if (!entry || entry.stale) {
      leftOut.push(label);
      return [];
    }
    const scale = def.perUsd ? 1 / def.perUsd : 1;
    const category: Category = entry.category;
    const fmt = (n: number) => formatSeriesValue(n, category, digits);
    const number = fmt(entry.value * scale);
    const prev = entry.change.prev;
    const fresh = isFresh(entry, date);
    // The move is written to as many places as the value; one too small to show at that precision
    // (a paisa on the dollar is a quarter of a paisa on the riyal) counts as no move.
    const places = fractionDigits(category, entry.value * scale);
    const moved = prev ? Number((prev.abs * scale).toFixed(places)) : 0;
    const dir = direction(moved);
    const change =
      fresh && prev && dir !== 'flat'
        ? {
            dir,
            amount: `${formatNumber(Math.abs(moved), digits, places, places)}${prev.pct === null ? '' : ` (${formatNumber(Math.abs(prev.pct), digits, 2, 2)}%)`}`,
          }
        : null;
    const since = formatShortDate(entry.date, lang, digits);
    return [
      {
        key: def.perUsd ? `${def.key}/${def.perUsd}` : def.key,
        emoji: def.emoji,
        label,
        value: def.plain ? number : taka(number),
        note: bn ? def.noteBn : def.noteEn,
        per: (bn ? def.perBn : def.perEn) ?? '',
        change,
        status: change ? '' : fresh ? s.unchanged : bn ? `${since} থেকে` : `since ${since}`,
      },
    ];
  });

  return {
    title: bn ? 'আজকের রেট ও দাম' : "Today's rates and prices",
    date,
    dateText: formatDate(date, lang, digits),
    rows,
    sources: bn ? 'উৎস: বাংলাদেশ ব্যাংক, বাজুস, বিইআরসি, ডিএসই' : 'Sources: Bangladesh Bank, BAJUS, BERC, DSE',
    footer: bn ? 'সব দাম, ইতিহাস ও ক্যালকুলেটর · bdrate.fyi' : 'Every price, its history and calculators · bdrate.fyi',
    leftOut,
  };
}

const ARROW = { up: '▲', down: '▼' } as const;

/** The post's text: the same numbers as the image, then the link. */
export function shareCaption(lang: Lang, card: ShareCard): string {
  const bn = lang === 'bn';
  const lines = card.rows.map((r) => {
    // "সোনা · ২২ ক্যারেট" reads better in a sentence as "সোনা (২২ ক্যারেট)".
    const [name, detail] = r.label.split(' · ');
    const label = detail ? `${name} (${detail})` : name;
    const move = r.change ? ` ${ARROW[r.change.dir]} ${r.change.amount}` : '';
    return `${r.emoji} ${label}: ${r.value}${r.per}${move}`;
  });
  const link = `${SITE_URL}${localePath(lang, '/')}`;
  return [
    `${card.title} · ${card.dateText}`,
    '',
    ...lines,
    '',
    bn ? `সব দাম, ইতিহাস ও ক্যালকুলেটর: ${link}` : `Every price, its history and calculators: ${link}`,
    '',
    bn ? '#ডলাররেট #সোনারদাম #বাংলাদেশ' : '#DollarRate #GoldPrice #Bangladesh',
  ].join('\n');
}

/** Where the image is served, and the name it saves under. */
export const shareImagePath = (lang: Lang) => `/share/${lang}.png`;
export const shareImageName = (lang: Lang, card: ShareCard) => `bdrate-${card.date}-${lang}.png`;
