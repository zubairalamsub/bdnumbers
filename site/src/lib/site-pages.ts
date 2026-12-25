// Every indexable page (paths without the /en prefix) and what its lastmod in sitemap.xml comes from.
// Phone pages come and go with the shops' stock, so they are listed from the data (phonePages below).
import { DISTRICTS, SERIES, dhakaDate, type Category, type LatestResponse, type PhonesResponse } from '@bdnumbers/shared';
import { CALCULATORS } from './calculators';
import { COMMODITIES, commodityPath } from './commodities';
import { CURRENCY_PAGES, currencyPath } from './currencies';
import { INDEX_GENERATED_PAGES } from './indexing';
import { MFS_RETRIEVED } from './mfs-fees';
import { PHONES_PATH, brandPath, byBrand, isIndexed, phonePath } from './phones';

type LastMod =
  /** Newest data change among these categories. */
  | { categories: readonly Category[] }
  /** Computed fresh each day (prayer times). */
  | { daily: true }
  /** A fixed date (e.g. when fees were last checked). */
  | { date: string }
  /** When the phone prices were last rebuilt. */
  | { phones: true }
  /** Nothing data-driven: no lastmod. */
  | null;

const ALL_CATEGORIES = [...new Set(SERIES.map((s) => s.category))];

/** When /privacy last changed; bump it whenever the policy text or the services it describes change. */
export const PRIVACY_UPDATED = '2026-12-12';

export const INDEXABLE_PAGES: ReadonlyArray<{ path: string; lastmod: LastMod }> = [
  { path: '/', lastmod: { categories: ALL_CATEGORIES } },
  { path: '/dollar-rate-today', lastmod: { categories: ['fx'] } },
  ...CURRENCY_PAGES.map((c) => ({ path: currencyPath(c), lastmod: { categories: ['fx'] } as const })),
  { path: '/gold-price-today', lastmod: { categories: ['gold'] } },
  { path: '/silver-price-today', lastmod: { categories: ['silver'] } },
  { path: '/market-price-today', lastmod: { categories: ['market'] } },
  ...(INDEX_GENERATED_PAGES ? COMMODITIES : []).map((c) => ({ path: commodityPath(c), lastmod: { categories: ['market'] } as const })),
  { path: PHONES_PATH, lastmod: { phones: true } },
  { path: '/share-market-today', lastmod: { categories: ['stock'] } },
  { path: '/weather', lastmod: { categories: ['weather'] } },
  { path: '/lowest-temperature-today', lastmod: { categories: ['weather'] } },
  { path: '/fuel-price', lastmod: { categories: ['fuel'] } },
  { path: '/lpg-price', lastmod: { categories: ['lpg'] } },
  { path: '/savings-rates', lastmod: { categories: ['savings'] } },
  { path: '/holidays', lastmod: { categories: ['holidays'] } },
  { path: '/prayer-times', lastmod: { daily: true } },
  ...(INDEX_GENERATED_PAGES ? DISTRICTS : []).map((d) => ({ path: `/prayer-times/${d.id}`, lastmod: { daily: true } as const })),
  { path: '/calculators', lastmod: null },
  ...CALCULATORS.map((c) => ({
    path: `/calculators/${c.slug}`,
    lastmod: (
      {
        'currency-converter': { categories: ['fx'] },
        gold: { categories: ['gold', 'silver'] },
        zakat: { categories: ['gold', 'silver'] },
        sanchayapatra: { categories: ['savings'] },
        'mobile-banking': { date: MFS_RETRIEVED },
      } as Record<string, LastMod>
    )[c.slug] ?? null,
  })),
  { path: '/about', lastmod: null },
  { path: '/contact', lastmod: null },
  { path: '/privacy', lastmod: { date: PRIVACY_UPDATED } },
];

/** Phone and brand pages offered to search engines (see isIndexed), with when a price on them last changed. */
export function phonePages(phones: PhonesResponse): Array<{ path: string; lastmod: LastMod }> {
  const changed = (models: PhonesResponse['models']) => ({
    date: models.flatMap((m) => m.offers.map((o) => o.changed_at)).sort().at(-1) ?? phones.generated_at,
  });
  return [
    ...byBrand(phones.models)
      .filter((b) => b.models.some(isIndexed))
      .map((b) => ({ path: brandPath(b.brand.id), lastmod: changed(b.models) })),
    ...phones.models.filter(isIndexed).map((m) => ({ path: phonePath(m), lastmod: changed([m]) })),
  ];
}

/** When a page's content last changed, from the data behind it (W3C datetime), or null. */
export function lastModified(lastmod: LastMod, latest: LatestResponse, phones?: PhonesResponse): string | null {
  if (lastmod === null) return null;
  if ('date' in lastmod) return lastmod.date;
  if ('phones' in lastmod) return phones?.generated_at || null;
  if ('daily' in lastmod) return dhakaDate();
  const times = latest.series
    .filter((e) => lastmod.categories.includes(e.category))
    .map((e) => e.fetched_at)
    .filter((t): t is string => t !== null)
    .sort();
  return times.at(-1) ?? null;
}
