// The lowest-temperature page: every district ranked by MET Norway's forecast low for the next 24 hours.
// The eight division cities are series in latest.json; the other 56 districts come from
// /api/weather/districts.json. Pure, so the build and the browser refresh rank them the same way.
import {
  DISTRICTS,
  DIVISIONS,
  WEATHER_CITIES,
  formatNumber,
  weatherCondition,
  type Digits,
  type DistrictWeatherResponse,
  type DivisionId,
  type Lang,
  type LatestEntry,
} from '@bdnumbers/shared';
import { STRINGS } from '../i18n';

export interface ColdRow {
  id: string;
  bn: string;
  en: string;
  division: DivisionId;
  /** The next 24 hours' forecast low and high, °C. */
  min24: number;
  max24: number | null;
  /** The temperature this hour, °C. */
  temp: number;
  symbol: string | null;
  stale: boolean;
}

export interface Coldest {
  /** Coldest first; districts without a forecast low are left out. */
  rows: ColdRow[];
  lowest: ColdRow | null;
  /** The five coldest. */
  top: ColdRow[];
}

const CITY_IDS = new Set(WEATHER_CITIES.map((c) => c.id));
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The latest.json series a refresh needs: each division city's temperature, sorted for one shared cached URL. */
export const CITY_TEMP_KEYS = WEATHER_CITIES.map((c) => `weather_${c.id}_temp`).sort();

export function rankColdest(cityEntries: readonly LatestEntry[], districts: DistrictWeatherResponse | null): Coldest {
  const byKey = new Map(cityEntries.map((e) => [e.key, e]));
  const rows: ColdRow[] = [];
  for (const d of DISTRICTS) {
    const base = { id: d.id, bn: d.bn, en: d.en, division: d.division };
    if (CITY_IDS.has(d.id)) {
      const e = byKey.get(`weather_${d.id}_temp`);
      const min24 = num(e?.meta?.min24);
      if (!e || min24 === null) continue;
      const symbol = e.meta?.symbol;
      rows.push({ ...base, min24, max24: num(e.meta?.max24), temp: e.value, symbol: typeof symbol === 'string' ? symbol : null, stale: e.stale });
    } else {
      const w = districts?.districts[d.id];
      if (!w || num(w.min24) === null) continue;
      rows.push({ ...base, min24: w.min24!, max24: num(w.max24), temp: w.temp, symbol: w.symbol, stale: w.stale });
    }
  }
  rows.sort((a, b) => a.min24 - b.min24 || a.temp - b.temp || a.en.localeCompare(b.en));
  return { rows, lowest: rows[0] ?? null, top: rows.slice(0, 5) };
}

export type ColdBand = 'mild' | 'moderate' | 'severe' | 'very-severe';

/**
 * The Bangladesh Meteorological Department's cold-wave band a minimum temperature would fall in:
 * mild 8.1–10°C, moderate 6.1–8°C, severe 4.1–6°C, very severe 4°C or below (the legend on BMD's daily
 * forecast). Above 10°C, none.
 */
export function coldBand(min: number): ColdBand | null {
  if (min > 10) return null;
  if (min > 8) return 'mild';
  if (min > 6) return 'moderate';
  if (min > 4) return 'severe';
  return 'very-severe';
}

export const COLD_BANDS: Record<ColdBand, { bn: string; en: string; range: { bn: string; en: string } }> = {
  mild: { bn: 'মৃদু শৈত্যপ্রবাহ', en: 'Mild cold wave', range: { bn: '৮.১–১০°সে', en: '8.1–10°C' } },
  moderate: { bn: 'মাঝারি শৈত্যপ্রবাহ', en: 'Moderate cold wave', range: { bn: '৬.১–৮°সে', en: '6.1–8°C' } },
  severe: { bn: 'তীব্র শৈত্যপ্রবাহ', en: 'Severe cold wave', range: { bn: '৪.১–৬°সে', en: '4.1–6°C' } },
  'very-severe': { bn: 'অতি তীব্র শৈত্যপ্রবাহ', en: 'Very severe cold wave', range: { bn: '৪°সে বা তার কম', en: '4°C or below' } },
};

// ---------- markup ----------
// The ranking's changing parts as HTML, used by the build (set:html) and by the browser refresh alike, so a
// refresh redraws exactly what the build drew. Numbers are [data-num] spans the site script re-renders when
// the digits switch flips. Every string here is a catalog name or a formatted number; esc() is a backstop.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function numHtml(value: number, digits: Digits, fd = 1): string {
  return `<span data-num="${value}" data-fd="${fd}">${esc(formatNumber(value, digits, fd, fd))}</span>`;
}

const name = (r: ColdRow, lang: Lang) => esc(lang === 'bn' ? r.bn : r.en);

/** The headline: the national lowest and the five coldest. Empty when there is nothing to rank. */
export function headlineHtml(c: Coldest, lang: Lang, digits: Digits): string {
  const low = c.lowest;
  if (!low) return '';
  const bn = lang === 'bn';
  const unit = bn ? '°সে' : '°C';
  const band = coldBand(low.min24);
  const sentence = bn
    ? `আগামী ২৪ ঘণ্টায় সবচেয়ে কম তাপমাত্রার পূর্বাভাস <strong>${name(low, lang)}</strong> জেলায়, ${numHtml(low.min24, digits)}${unit}।`
    : `The lowest forecast for the next 24 hours is ${numHtml(low.min24, digits)}${unit}, in <strong>${name(low, lang)}</strong>.`;
  const top = c.top
    .map(
      (r) =>
        `<li class="rounded-full border border-hairline px-2.5 py-0.5">${name(r, lang)} <span class="font-semibold">${numHtml(r.min24, digits)}°</span></li>`,
    )
    .join('');
  return [
    `<p class="text-[0.9375rem] font-semibold text-ink-2">${bn ? 'দেশের সর্বনিম্ন' : 'Lowest in the country'}</p>`,
    `<p class="mt-1 text-4xl font-semibold leading-tight sm:text-5xl">${numHtml(low.min24, digits)}<span class="ml-0.5 text-lg font-normal text-ink-2">${unit}</span> <span class="text-2xl sm:text-3xl">${name(low, lang)}</span></p>`,
    `<p class="mt-2 text-[0.9375rem]">${sentence}${
      band
        ? bn
          ? ` এটি <span class="font-semibold text-warn-ink">${esc(COLD_BANDS[band].bn)}</span>-এর সীমায়।`
          : ` That is in the <span class="font-semibold text-warn-ink">${esc(COLD_BANDS[band].en.toLowerCase())}</span> range.`
        : ''
    }</p>`,
    `<p class="mt-3 text-sm text-ink-2">${bn ? 'সবচেয়ে ঠান্ডা ৫ জেলা' : 'The five coldest districts'}</p>`,
    `<ol class="mt-1 flex flex-wrap gap-2 text-sm">${top}</ol>`,
  ].join('');
}

/** The table's rows, coldest first and highlighted; a low of 10°C or less is marked with its cold-wave band. */
export function rowsHtml(c: Coldest, lang: Lang, digits: Digits): string {
  return c.rows
    .map((r, i) => {
      const band = coldBand(r.min24);
      const division = esc(DIVISIONS[r.division][lang]);
      const sky = weatherCondition(r.symbol, lang);
      const stale = r.stale
        ? ` <span class="badge text-xs text-warn-ink" title="${esc(STRINGS[lang].staleHint)}">${esc(STRINGS[lang].stale)}</span>`
        : '';
      return [
        `<tr${i === 0 ? ' class="bg-[var(--series-wash)]"' : ''} data-district="${esc(r.id)}">`,
        `<td class="text-ink-2">${numHtml(i + 1, digits, 0)}</td>`,
        `<th scope="row" class="whitespace-normal text-left font-normal"><span${i === 0 ? ' class="font-semibold"' : ''}>${name(r, lang)}</span>${stale}`,
        `<span class="block text-xs text-muted sm:hidden">${division}</span>`,
        band ? `<span class="block text-xs font-semibold text-warn-ink">${esc(COLD_BANDS[band][lang])}</span>` : '',
        `</th>`,
        `<td class="hidden text-left text-ink-2 sm:table-cell">${division}</td>`,
        `<td class="font-semibold">${numHtml(r.min24, digits)}°</td>`,
        `<td>${r.max24 === null ? '—' : `${numHtml(r.max24, digits)}°`}</td>`,
        `<td class="text-ink-2">${sky ? `<span class="wx-icon" aria-hidden="true">${sky.icon}</span> ` : ''}${numHtml(r.temp, digits)}°</td>`,
        `</tr>`,
      ].join('');
    })
    .join('');
}
