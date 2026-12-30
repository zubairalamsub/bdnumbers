import { describe, expect, it } from 'vitest';
import {
  effectiveDate,
  extractBhoriPrices,
  isGoldPriceHeadline,
  parseBdPostArticle,
  parseBdPostSearch,
  parseUnbArticle,
  parseUnbSearch,
} from '../src/sources/bajusMirror';
import bdpostGold1230 from './fixtures/bdpost-gold-2026-12-30.html?raw';
import bdpostSearch1230 from './fixtures/bdpost-search-bhori-2026-12-30.html?raw';
import unbGold1031 from './fixtures/unb-gold-2026-10-31.html?raw';
import unbGold1202 from './fixtures/unb-gold-2026-12-02.html?raw';
import unbGold1205 from './fixtures/unb-gold-2026-12-05.html?raw';
import unbGold1227 from './fixtures/unb-gold-2026-12-27.html?raw';
import unbSearch1230 from './fixtures/unb-search-gold-2026-12-30.html?raw';
import { FIXTURES, UNB_ARTICLE_URL } from './helpers';

describe('parseUnbSearch', () => {
  it('picks the newest gold price article', async () => {
    expect((await parseUnbSearch(FIXTURES.unbSearch))[0]).toBe(UNB_ARTICLE_URL);
  });

  it('finds headlines that never say "price", newest first', async () => {
    const urls = await parseUnbSearch(unbSearch1230);
    expect(urls.slice(0, 3)).toEqual([
      'https://unb.com.bd/category/Business/gold-gets-cheaper-sheds-tk-1575-per-bhori/203679',
      'https://unb.com.bd/category/Business/gold-gets-cheaper-by-tk-3149-a-bhori/203339',
      'https://unb.com.bd/category/Business/gold-becomes-cheaper-by-tk-3150-per-bhori/203143',
    ]);
    expect(urls.some((u) => /airport|seized/.test(u))).toBe(false);
  });

  it('tells price headlines from other gold news', () => {
    expect(isGoldPriceHeadline('Gold gets cheaper, sheds Tk 1,575 per bhori')).toBe(true);
    expect(isGoldPriceHeadline('Gold price jumps Tk 6,823 per bhori')).toBe(true);
    expect(isGoldPriceHeadline('Two held with Tk 2.41cr gold at Dhaka airport')).toBe(false);
    expect(isGoldPriceHeadline('Gold, foreign cigarettes seized at Dhaka airport')).toBe(false);
    expect(isGoldPriceHeadline('global gold prices hit lowest level since september 2025')).toBe(false);
  });

  it('fails loudly when there are no gold price articles', async () => {
    await expect(parseUnbSearch('<html><body><a href="/x/1">Cricket</a></body></html>')).rejects.toThrow(
      /no gold price article/,
    );
  });
});

describe('parseUnbArticle', () => {
  it('reads the 27 December 2026 cut', async () => {
    const url = 'https://unb.com.bd/category/Business/gold-gets-cheaper-sheds-tk-1575-per-bhori/203679';
    const { points } = await parseUnbArticle(unbGold1227, url);
    const gold = points.find((p) => p.series_key === 'gold_22k')!;
    expect(gold.date).toBe('2026-12-27');
    expect(gold.value).toBe(200_504);
  });

  it('reads "the traditional (sonaton) method"', () => {
    const { gold } = extractBhoriPrices(
      'BAJUS set the price of one bhori of 22-carat gold at Tk 203,653. 21-carat gold will sell at Tk 194,497 per bhori, 18-carat gold at Tk 167,087, and gold of the traditional (sonaton) method at Tk 136,177.',
    );
    expect(gold.get('traditional')).toBe(136_177);
  });

  it('reads per-bhori gold prices and skips silver whose karat ladder is broken', async () => {
    const { points, warnings } = await parseUnbArticle(FIXTURES.unbArticle, UNB_ARTICLE_URL);
    const v = Object.fromEntries(points.map((p) => [p.series_key, p.value]));

    expect(v).toEqual({
      gold_22k: 228_031,
      gold_21k: 217_767,
      gold_18k: 187_032,
      gold_traditional: 152_798,
    });
    expect(new Set(points.map((p) => p.date))).toEqual(new Set(['2026-10-13']));
    expect(points[0]!.meta).toMatchObject({ source: 'mirror', mirror: 'unb', url: UNB_ARTICLE_URL });
    // The article says 21K silver is Tk 4,966 while 22K is Tk 4,199: a typo, so silver is not trusted.
    expect(warnings).toEqual([expect.stringMatching(/UNB silver skipped: .*silver 21k \(4966\) is not below 22k \(4199\)/)]);
  });

  it('takes the new price, not the cut, when the first sentence gives only the cut', async () => {
    // "the price of 22-carat gold … reduced by Tk 5,481 per bhori" comes first; the price is in the next
    // sentence ("has been fixed at Tk 217,592"). Taking Tk 5,481 as the price stalled gold for six days.
    const url = 'https://unb.com.bd/category/Business/gold-prices-slashed-by-tk-5481-per-bhori-in-bangladesh/199178';
    const { points, warnings } = await parseUnbArticle(unbGold1031, url);
    const v = Object.fromEntries(points.map((p) => [p.series_key, p.value]));
    expect(v).toEqual({
      gold_22k: 217_592,
      gold_21k: 207_794,
      gold_18k: 178_459,
      gold_traditional: 145_800,
      silver_22k: 3_499,
      silver_21k: 3_383,
      silver_18k: 2_916,
      silver_traditional: 2_216,
    });
    // "The new prices came into effect at 10am on Saturday": published Saturday 31 October.
    expect(new Set(points.map((p) => p.date))).toEqual(new Set(['2026-10-31']));
    expect(warnings).toEqual([]);
  });

  it('skips a lakh threshold, reads the price from the next sentence and follows a karat list', async () => {
    // "brought the price of 22-carat gold … back below Tk 2 lakh per bhori (11.664 grams). It has been set
    // at Tk 199,454": reading "Tk 2" as the 22K price stalled gold from 27 November to 3 December. The
    // same report has "gold under the traditional method" and "22-carat silver sells at Tk 3,208 per bhori,
    // 21-carat at Tk 3,091, …", and repeats 1 December's prices further down.
    const url = 'https://unb.com.bd/category/Business/gold-prices-fall-by-tk-4199-in-two-rounds-after-four-straight-hikes/201804';
    const { points, warnings } = await parseUnbArticle(unbGold1202, url);
    const v = Object.fromEntries(points.map((p) => [p.series_key, p.value]));
    expect(v).toEqual({
      gold_22k: 199_454,
      gold_21k: 190_473,
      gold_18k: 163_646,
      gold_traditional: 133_378,
      silver_22k: 3_208,
      silver_21k: 3_091,
      silver_18k: 2_624,
      silver_traditional: 1_983,
    });
    // "the new rates took effect this morning": published Wednesday 2 December.
    expect(new Set(points.map((p) => p.date))).toEqual(new Set(['2026-12-02']));
    expect(warnings).toEqual([]);
  });

  it('reads "gold made by the traditional method" and "silver of 21-carat"', async () => {
    // Both phrasings were new on 5 December; without them gold lacked its traditional price and silver its
    // 21K and 18K ones, so the whole report was rejected and both metals stayed stale for a week. The
    // report opens with the size of the rise ("going up by Tk 6,823 per bhori"), which is not a price.
    const url =
      'https://unb.com.bd/category/Business/gold-price-jumps-tk-6823-per-bhori-biggest-single-day-hike-in-two-months/202059';
    const { points, warnings } = await parseUnbArticle(unbGold1205, url);
    const v = Object.fromEntries(points.map((p) => [p.series_key, p.value]));
    expect(v).toEqual({
      gold_22k: 209_427,
      gold_21k: 199_979,
      gold_18k: 171_811,
      gold_traditional: 140_026,
      silver_22k: 3_383,
      silver_21k: 3_208,
      silver_18k: 2_799,
      silver_traditional: 2_100,
    });
    // "rose sharply on Saturday": published Saturday 5 December.
    expect(new Set(points.map((p) => p.date))).toEqual(new Set(['2026-12-05']));
    expect(warnings).toEqual([]);
  });

  it('rejects an article that is not about BAJUS prices', async () => {
    const page = '<div class="news-article-text-block"><p>World gold prices rose.</p></div>';
    await expect(parseUnbArticle(page, 'https://unb.com.bd/x/1')).rejects.toThrow(/does not mention BAJUS/);
  });
});

describe('extractBhoriPrices', () => {
  it('takes the first mention of each karat and the largest amount near it', () => {
    const text =
      'BAJUS raised 22-carat gold by Tk 1,050 to Tk 200,000 per bhori. 21-carat gold will cost Tk 190,000, ' +
      'up Tk 900. The price of 18-carat gold is Tk 160,000, while gold of the traditional method costs Tk 130,000. ' +
      'Earlier, 22-carat gold was Tk 198,950.';
    expect(Object.fromEntries(extractBhoriPrices(text).gold)).toEqual({
      '22k': 200_000,
      '21k': 190_000,
      '18k': 160_000,
      traditional: 130_000,
    });
  });
});

describe('effectiveDate', () => {
  // 2026-10-13 was a Tuesday.
  it('resolves the weekday named in the article around the publish date', () => {
    expect(effectiveDate('The new prices took effect from 10am Tuesday.', '2026-10-13')).toBe('2026-10-13');
    expect(effectiveDate('The new prices will be effective across the country from Thursday.', '2026-10-13')).toBe('2026-10-15');
    expect(effectiveDate('The prices took effect from Monday.', '2026-10-13')).toBe('2026-10-12');
  });
  it('handles today, tomorrow and no mention', () => {
    expect(effectiveDate('effective from tomorrow', '2026-10-13')).toBe('2026-10-14');
    expect(effectiveDate('effective from today', '2026-10-13')).toBe('2026-10-13');
    expect(effectiveDate('BAJUS cut prices.', '2026-10-13')).toBe('2026-10-13');
  });
});

describe('Bangladesh Post mirror', () => {
  const url = 'https://bangladeshpost.net/posts/gold-price-cut-by-tk-1-049-per-bhori-in-bangladesh-176916';

  it('lists gold price articles newest first, skipping other gold news', async () => {
    const urls = await parseBdPostSearch(bdpostSearch1230);
    expect(urls[0]).toBe(url);
    expect(urls.some((u) => /global|seized/.test(u))).toBe(false);
  });

  it('reads the 30 December 2026 cut, not the 28 December rates quoted after it', async () => {
    const { points, mirror } = await parseBdPostArticle(bdpostGold1230, url);
    const v = Object.fromEntries(points.map((p) => [p.series_key, p.value]));
    expect(mirror).toBe('bdpost');
    expect(points[0]!.date).toBe('2026-12-30');
    expect(v).toMatchObject({ gold_22k: 198_405, gold_21k: 189_482, gold_18k: 162_771, gold_traditional: 132_678 });
    expect(points[0]!.meta).toMatchObject({ source: 'mirror', mirror: 'bdpost', url, article_date: '2026-12-30' });
  });
});
