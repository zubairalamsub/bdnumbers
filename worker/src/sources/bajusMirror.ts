import { KARAT_ORDER, toIsoDate, type Point } from '@bdnumbers/shared';
import { ParseError, errorMessage } from '../lib/errors';
import { Extractor } from '../lib/html';
import { fetchText } from '../lib/http';
import type { Env } from '../env';
import { effectiveDate, extractBhoriPrices } from './bajusMirrorParse';
import { assertKaratLadder } from './metals';

export { effectiveDate, extractBhoriPrices };

/**
 * UNB (United News of Bangladesh) reports every BAJUS price change, quoting per-bhori prices. Searching
 * for just "gold" matters: UNB's search matches the whole phrase, and many headlines never say "price"
 * ("Gold gets cheaper, sheds Tk 1,575 per bhori").
 */
export const UNB_SEARCH_URL = 'https://unb.com.bd/search?q=gold';

/** How many of the newest candidate articles to try before giving up. */
const MAX_ARTICLES = 3;

export type MirrorName = 'unb' | 'bdpost';

export interface MirrorResult {
  mirror: MirrorName;
  url: string;
  points: Point[];
  warnings: string[];
}

/**
 * Fallback for BAJUS: newest UNB gold-price article → per-bhori prices, flagged `source: "mirror"`.
 * A headline can look like a price story without being one (world gold prices, a seizure), so the
 * newest few candidates are tried in turn until one quotes BAJUS's per-bhori prices.
 */
export async function fetchUnbMirror(env: Env): Promise<MirrorResult> {
  const urls = (await parseUnbSearch(await fetchText(env, UNB_SEARCH_URL))).slice(0, MAX_ARTICLES);
  const errors: string[] = [];
  for (const url of urls) {
    try {
      return await parseUnbArticle(await fetchText(env, url), url);
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }
  throw new ParseError(`no usable UNB gold article: ${errors.join('; ')}`);
}

/** A headline about the domestic gold price: mentions gold, and a price, per-bhori rate or a move. */
export function isGoldPriceHeadline(text: string): boolean {
  return (
    /\bgold\b/i.test(text) &&
    /\b(prices?|bhori|cheaper|costlier|dearer|bajus)\b/i.test(text) &&
    !/\b(seiz\w*|smuggl\w*|held|arrest\w*|recovered|global|world|international|reserves?)\b/i.test(text)
  );
}

/** URLs of gold price articles in UNB search results, newest (highest article id) first. */
export async function parseUnbSearch(html: string): Promise<string[]> {
  const x = new Extractor();
  const anchors = x.anchors('a[href]');
  await x.run(html);

  const byId = new Map<number, string>();
  for (const a of anchors) {
    if (!isGoldPriceHeadline(a.text)) continue;
    const url = new URL(a.href, 'https://unb.com.bd/').href;
    const m = /^https:\/\/unb\.com\.bd\/category\/[^?#]+\/(\d+)$/.exec(url);
    if (m) byId.set(Number(m[1]), url);
  }
  if (byId.size === 0) throw new ParseError('no gold price article in UNB search results');
  return [...byId.entries()].sort((a, b) => b[0] - a[0]).map(([, url]) => url);
}

export async function parseUnbArticle(html: string, url: string): Promise<MirrorResult> {
  const x = new Extractor();
  const paragraphs = x.text('.news-article-text-block p');
  const postMeta = x.text('ul.post-meta li');
  await x.run(html);

  const published = postMeta.map((t) => /Publish-\s*([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(t)).find((m) => m !== null);
  const publishedOn = published ? toIsoDate(published[3]!, published[1]!, published[2]!) : null;
  return articlePrices('unb', 'UNB', paragraphs.join(' '), publishedOn, url);
}

/**
 * Bangladesh Post also reports BAJUS changes, often the same morning, while UNB can lag by days. Its
 * search for "bhori" lists only price stories, newest first.
 */
export const BDPOST_SEARCH_URL = 'https://bangladeshpost.net/search?query=bhori';

export async function fetchBdPostMirror(env: Env): Promise<MirrorResult> {
  const urls = (await parseBdPostSearch(await fetchText(env, BDPOST_SEARCH_URL))).slice(0, MAX_ARTICLES);
  const errors: string[] = [];
  for (const url of urls) {
    try {
      return await parseBdPostArticle(await fetchText(env, url), url);
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }
  throw new ParseError(`no usable Bangladesh Post gold article: ${errors.join('; ')}`);
}

/**
 * URLs of gold price articles in Bangladesh Post search results, newest (highest trailing id) first.
 * Its result links hold the headline and an excerpt, so the headline is read from the URL slug.
 */
export async function parseBdPostSearch(html: string): Promise<string[]> {
  const x = new Extractor();
  const hrefs = x.attrs('a[href]', 'href');
  await x.run(html);

  const byId = new Map<number, string>();
  for (const href of hrefs) {
    const url = new URL(href, 'https://bangladeshpost.net/').href;
    const m = /^https:\/\/bangladeshpost\.net\/posts\/([a-z0-9-]+)-(\d+)$/.exec(url);
    if (m && isGoldPriceHeadline(m[1]!.replace(/-/g, ' '))) byId.set(Number(m[2]), url);
  }
  if (byId.size === 0) throw new ParseError('no gold price article in Bangladesh Post search results');
  return [...byId.entries()].sort((a, b) => b[0] - a[0]).map(([, url]) => url);
}

export async function parseBdPostArticle(html: string, url: string): Promise<MirrorResult> {
  const x = new Extractor();
  const paragraphs = x.text('.post-details-content p');
  await x.run(html);

  // "<strong>Published</strong> : 30 Dec 2026 10:51 AM"
  const published = /Published\s*<\/strong>\s*:\s*(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/.exec(html);
  const publishedOn = published ? toIsoDate(published[3]!, published[2]!, published[1]!) : null;
  return articlePrices('bdpost', 'Bangladesh Post', paragraphs.join(' '), publishedOn, url);
}

/** Per-bhori prices from a news report of a BAJUS change, as points flagged `source: "mirror"`. */
function articlePrices(
  mirror: MirrorName,
  label: string,
  body: string,
  publishedOn: string | null,
  url: string,
): MirrorResult {
  if (!/BAJUS|Bangladesh Jewell?ers/i.test(body)) throw new ParseError(`article does not mention BAJUS (${url})`);
  if (!publishedOn) throw new ParseError(`publish date not found (${url})`);
  const date = effectiveDate(body, publishedOn);

  const prices = extractBhoriPrices(body);
  const points: Point[] = [];
  const warnings: string[] = [];
  for (const metal of ['gold', 'silver'] as const) {
    try {
      assertKaratLadder(metal, prices[metal], label);
    } catch (err) {
      warnings.push(`${label} ${metal} skipped: ${errorMessage(err)}`);
      continue;
    }
    for (const k of KARAT_ORDER) {
      points.push({
        series_key: `${metal}_${k}`,
        date,
        value: prices[metal].get(k)!,
        meta: { source: 'mirror', mirror, url, article_date: publishedOn },
      });
    }
  }
  if (points.length === 0) throw new ParseError(`no usable prices in ${url}: ${warnings.join('; ')}`);
  return { mirror, url, points, warnings };
}
