import { DISTRICTS, WEATHER_CITIES, type DistrictWeather, type DistrictWeatherResponse, type LatestEntry } from '@bdnumbers/shared';
import { describe, expect, it } from 'vitest';
import { CITY_TEMP_KEYS, coldBand, headlineHtml, rankColdest, rowsHtml } from './coldest';

const city = (id: string, value: number, meta: Record<string, unknown> | null, stale = false): LatestEntry => ({
  key: `weather_${id}_temp`,
  name_bn: id,
  name_en: id,
  unit: '°C',
  category: 'weather',
  source_name: 'MET Norway',
  source_url: 'https://www.met.no/en',
  value,
  date: '2026-12-14T12:00',
  fetched_at: null,
  checked_at: null,
  stale,
  overridden: false,
  meta,
  change: { prev: null, d7: null, d30: null, y1: null },
});

const district = (o: Partial<DistrictWeather>): DistrictWeather => ({
  time: '2026-12-14T12:00',
  temp: 22,
  humidity: 70,
  wind: 5,
  rain: 0,
  symbol: 'fair_day',
  max24: 24,
  min24: 14,
  stale: false,
  ...o,
});

const HQ = new Set(WEATHER_CITIES.map((c) => c.id));
const OTHERS = DISTRICTS.filter((d) => !HQ.has(d.id));

/** Every city and district, each with the same low unless overridden. */
function full(overrides: Record<string, Partial<DistrictWeather>> = {}): { cities: LatestEntry[]; districts: DistrictWeatherResponse } {
  return {
    cities: WEATHER_CITIES.map((c) => city(c.id, 22, { min24: 15, max24: 24, symbol: 'cloudy', ...overrides[c.id] })),
    districts: {
      generated_at: '2026-12-14T06:15:00Z',
      districts: Object.fromEntries(OTHERS.map((d) => [d.id, district(overrides[d.id] ?? {})])),
    },
  };
}

describe('rankColdest', () => {
  it('merges the 8 division cities and the 56 other districts into 64 rows', () => {
    const { cities, districts } = full();
    const { rows } = rankColdest(cities, districts);
    expect(OTHERS).toHaveLength(56);
    expect(rows).toHaveLength(64);
    expect(new Set(rows.map((r) => r.id)).size).toBe(64);
    const dhaka = rows.find((r) => r.id === 'dhaka')!;
    expect(dhaka).toMatchObject({ bn: 'ঢাকা', en: 'Dhaka', division: 'dhaka', min24: 15, max24: 24, temp: 22, symbol: 'cloudy', stale: false });
  });

  it('sorts coldest first, a tie going to the colder hour, and picks the lowest and the five coldest', () => {
    const { cities, districts } = full({
      panchagarh: { min24: 7.2, temp: 18 },
      thakurgaon: { min24: 7.2, temp: 17.5 },
      rangpur: { min24: 8.1 },
      dinajpur: { min24: 9.9 },
      kurigram: { min24: 10 },
      'coxs-bazar': { min24: 19 },
    });
    const { rows, lowest, top } = rankColdest(cities, districts);
    expect(rows.slice(0, 5).map((r) => r.id)).toEqual(['thakurgaon', 'panchagarh', 'rangpur', 'dinajpur', 'kurigram']);
    expect(lowest?.id).toBe('thakurgaon');
    expect(top.map((r) => r.id)).toEqual(rows.slice(0, 5).map((r) => r.id));
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.min24).toBeGreaterThanOrEqual(rows[i - 1]!.min24);
  });

  it('drops districts and cities with no forecast low', () => {
    const { cities, districts } = full({ sylhet: { min24: null }, bogura: { min24: null } });
    delete districts.districts.jashore;
    const ids = rankColdest(cities.filter((c) => c.key !== 'weather_khulna_temp'), districts).rows.map((r) => r.id);
    expect(ids).toHaveLength(60);
    for (const gone of ['sylhet', 'bogura', 'jashore', 'khulna']) expect(ids).not.toContain(gone);
  });

  it('carries staleness and copes with no district snapshot at all', () => {
    const cities = [city('rangpur', 20, { min24: 11.1, max24: 23 }, true), city('dhaka', 22, { min24: 14.9 })];
    const { rows, lowest } = rankColdest(cities, null);
    expect(rows.map((r) => r.id)).toEqual(['rangpur', 'dhaka']);
    expect(lowest).toMatchObject({ id: 'rangpur', stale: true, symbol: null });
    expect(rows[1]!.max24).toBeNull();
    expect(rankColdest([], null)).toEqual({ rows: [], lowest: null, top: [] });
  });

  it('asks latest.json for the eight city temperatures, sorted', () => {
    expect(CITY_TEMP_KEYS).toHaveLength(8);
    expect(CITY_TEMP_KEYS).toEqual([...CITY_TEMP_KEYS].sort());
  });
});

describe('coldBand', () => {
  it('follows the BMD cold-wave bands', () => {
    expect(coldBand(10.1)).toBeNull();
    expect(coldBand(10)).toBe('mild');
    expect(coldBand(8.1)).toBe('mild');
    expect(coldBand(8)).toBe('moderate');
    expect(coldBand(6)).toBe('severe');
    expect(coldBand(4.1)).toBe('severe');
    expect(coldBand(4)).toBe('very-severe');
    expect(coldBand(-1)).toBe('very-severe');
  });
});

describe('markup', () => {
  const { cities, districts } = full({ panchagarh: { min24: 7.5 }, thakurgaon: { min24: 9.2, max24: null } });
  const coldest = rankColdest(cities, districts);

  it('names the lowest and its band in the headline, in Bengali digits for bn', () => {
    const en = headlineHtml(coldest, 'en', 'latn');
    expect(en).toContain('<strong>Panchagarh</strong>');
    expect(en).toContain('>7.5</span>°C');
    expect(en).toContain('moderate cold wave');
    expect(headlineHtml(coldest, 'bn', 'beng')).toContain('<strong>পঞ্চগড়</strong> জেলায়, <span data-num="7.5" data-fd="1">৭.৫</span>°সে');
    expect(headlineHtml(rankColdest([], null), 'en', 'latn')).toBe('');
  });

  it('highlights the coldest row and marks lows of 10°C or less with their band', () => {
    const html = rowsHtml(coldest, 'en', 'latn');
    const rows = html.split('</tr>').filter(Boolean);
    expect(rows).toHaveLength(64);
    expect(rows[0]).toContain('bg-[var(--series-wash)]');
    expect(rows[0]).toContain('Moderate cold wave');
    expect(rows[1]).toContain('Mild cold wave');
    expect(rows[1]).toContain('<td>—</td>');
    expect(rows[1]).not.toContain('series-wash');
    expect(rows[2]).not.toContain('cold wave');
  });
});
