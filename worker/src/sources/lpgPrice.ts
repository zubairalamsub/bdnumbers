import { UNB_LPG_SEARCH_URL, toIsoDate, type Point } from '@bdnumbers/shared';
import { ParseError, errorMessage } from '../lib/errors';
import { Extractor } from '../lib/html';
import { fetchText } from '../lib/http';
import type { Source } from './types';

/**
 * BERC fixes the private LPG price every month but publishes it only as an image, so this reads UNB's
 * report of each decision. Two independent figures are taken from the article — the 12 kg cylinder price
 * and the per-kg price — and must agree (12 × per kg ≈ cylinder), which guards against misreading prose.
 * Some reports give only the cylinder price ("raised the price of a 12 kg … cylinder by Tk 75 to
 * Tk 2,135"). Those must state the size of the change next to it, and the per-kg price is then the
 * cylinder price ÷ 12, marked `derived` in its meta (BERC's own per-kg figure can differ by a few paisa).
 */

/** A monthly change larger than this share of the new price means the prose was misread. */
const MAX_CHANGE_SHARE = 0.25;

/** LPG article URLs from UNB search results, newest (highest id) first. */
export async function parseUnbLpgSearch(html: string): Promise<string[]> {
  const x = new Extractor();
  const anchors = x.anchors('a[href]');
  await x.run(html);
  const found = new Map<number, string>();
  for (const a of anchors) {
    if (!/\bLPG\b/.test(a.text) || !/price/i.test(a.text)) continue;
    const url = new URL(a.href, 'https://unb.com.bd/').href;
    const id = /^https:\/\/unb\.com\.bd\/category\/[^?#]+\/(\d+)$/.exec(url)?.[1];
    if (id) found.set(Number(id), url);
  }
  if (found.size === 0) throw new ParseError('no LPG price article in UNB search results');
  return [...found.entries()].sort(([a], [b]) => b - a).map(([, url]) => url);
}

const amount = (s: string) => Number(s.replace(/,/g, ''));

export async function parseUnbLpgArticle(html: string, url: string): Promise<Point[]> {
  const x = new Extractor();
  const paragraphs = x.text('.news-article-text-block p');
  const postMeta = x.text('ul.post-meta li');
  await x.run(html);
  const body = paragraphs.join(' ');
  if (!/BERC|Energy Regulatory Commission/.test(body)) throw new ParseError(`article does not cite BERC (${url})`);

  const published = postMeta.map((t) => /Publish-\s*([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(t)).find((m) => m !== null);
  const date = published ? toIsoDate(published[3]!, published[1]!, published[2]!) : null;
  if (!date) throw new ParseError(`publish date not found (${url})`);

  // "...taking the price of a 12kg cylinder up by Tk252 to Tk1,837" / "12kg cylinder now Tk1,837" /
  // "raised the price of a 12 kg liquefied petroleum gas (LPG) cylinder by Tk 75 to Tk 2,135"
  const cylinderMatch = /12\s?-?kg\b[^.]{0,60}?\bcylinder\b[^.]*?(?:\bto|\bnow|\bat)\s+Tk\s?([\d,]+)/i.exec(body);
  // "...fixed the retail price of private LPG, including VAT, at Tk153.06 per kg for October"
  const perKg = /\b(?:at|to)\s+Tk\s?([\d,]+(?:\.\d+)?)\s+per\s+(?:kg|kilogram|kilogramme)\b/i.exec(body)?.[1];
  if (!cylinderMatch) throw new ParseError(`12 kg cylinder price not found (${url})`);
  const twelve = amount(cylinderMatch[1]!);
  const meta = { source: 'mirror', mirror: 'unb', url };

  if (perKg) {
    const kg = amount(perKg);
    if (Math.abs(twelve - kg * 12) > 3) {
      throw new ParseError(`12 kg price Tk ${twelve} doesn't match Tk ${kg}/kg × 12 (${url})`);
    }
    return [
      { series_key: 'lpg_12kg', date, value: twelve, meta },
      { series_key: 'lpg_per_kg', date, value: kg, meta },
    ];
  }

  // No per-kg figure to check against: the same sentence must say how much the price moved.
  const change = /\bby\s+Tk\s?([\d,]+)/i.exec(cylinderMatch[0])?.[1];
  if (!change) throw new ParseError(`12 kg price Tk ${twelve} has no per-kg price or change to check it against (${url})`);
  if (amount(change) > twelve * MAX_CHANGE_SHARE) {
    throw new ParseError(`12 kg price Tk ${twelve} with a change of Tk ${amount(change)} looks misread (${url})`);
  }
  return [
    { series_key: 'lpg_12kg', date, value: twelve, meta },
    { series_key: 'lpg_per_kg', date, value: Math.round((twelve / 12) * 100) / 100, meta: { ...meta, derived: '12 kg price / 12' } },
  ];
}

export const lpgPrice: Source = {
  key: 'lpgPrice',
  cadence: 'periodic',
  writeMode: 'on-change',
  async fetch(env, ctx) {
    // Commentary pieces ("price hike adds to woes") and court news also mention LPG prices; take the newest
    // article that parses. Five, because in a month with no new price those pieces push the last one down.
    const urls = (await parseUnbLpgSearch(await fetchText(env, UNB_LPG_SEARCH_URL))).slice(0, 5);
    const errors: string[] = [];
    for (const url of urls) {
      try {
        const points = await parseUnbLpgArticle(await fetchText(env, url), url);
        if (errors.length > 0) ctx.warn(`skipped newer LPG articles: ${errors.join('; ')}`);
        return points;
      } catch (err) {
        errors.push(errorMessage(err));
      }
    }
    throw new Error(`no usable LPG article: ${errors.join('; ')}`);
  },
};
