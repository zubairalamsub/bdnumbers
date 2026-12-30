// Text-only parsing for UNB's reports of BAJUS price changes, shared by the Worker's UNB fallback
// (bajusMirror.ts) and the Node history backfill (scripts/backfill-gold.ts), so it must not depend on
// Worker-only APIs such as HTMLRewriter.
import { addDays, type Karat } from '@bdnumbers/shared';
import type { Metal } from './metals';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EFFECT = /\b(?:effective|effect)\b[^.]*?\b(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;

/**
 * The day BAJUS's new prices took effect, from article prose such as "effective from 10am Thursday" or
 * "took effect from Tuesday": the named weekday within three days of publication (so both "will take
 * effect" and "took effect" resolve), "today"/"tomorrow" relative to it, else the publish date itself.
 */
export function effectiveDate(text: string, published: string): string {
  const word = EFFECT.exec(text)?.[1]?.toLowerCase();
  if (!word || word === 'today') return published;
  if (word === 'tomorrow') return addDays(published, 1);
  const target = WEEKDAYS.indexOf(word);
  for (const offset of [0, 1, -1, 2, -2, 3, -3]) {
    const day = addDays(published, offset);
    if (new Date(`${day}T00:00:00Z`).getUTCDay() === target) return day;
  }
  return published;
}

/**
 * "22-carat gold", "silver of 21-carat", "gold of/under/made by the traditional (sonaton) method",
 * "traditional-method silver", or a bare "21-carat" (its metal comes from earlier in the sentence, or it
 * only marks where another karat starts).
 */
const MENTION =
  /\b(?<k1>22|21|18)[- ]?(?:carat|karat)\b(?:\s+(?<m1>gold|silver)\b)?|\b(?<m2>gold|silver)\s+of\s+(?<k2>22|21|18)[- ]?(?:carat|karat)\b|\b(?<m3>gold|silver)\s+(?:(?:made|produced)\s+)?(?:of|under|by|in)\s+the\s+traditional\s+(?:\([^)]{1,20}\)\s+)?method\b|\btraditional(?:[- ]method)?\s+(?<m4>gold|silver)\b/gi;
const AMOUNT = /(?:Tk\.?|BDT)\s*(\d[\d,]*(?:\.\d+)?)/gi;
/** Words before an amount that make it the size of a change, not a price: "by Tk 5,481", "down Tk 4,491". */
const CHANGE_BEFORE = /\b(?:by|down|up|(?:hike|cut|increase|decrease|rise|fall|drop|reduction|total)\s+of)\s*$/i;
/** Words before an amount that make it a threshold, not a price: "back below Tk 2 lakh". */
const THRESHOLD_BEFORE = /\b(?:below|above|over|under|beyond|nearly|almost|crossing|crossed|exceeding|exceeded|surpassing|surpassed)\s*$/i;
/** Words before an amount that make it the old price: "now sell at Tk 200,504, down from Tk 202,079". */
const PREVIOUS_BEFORE = /\bfrom\s*$/i;
/** A round figure ("Tk 2 lakh", "Tk 2.24 lakh") is a headline approximation, never the exact price. */
const ROUND_AFTER = /^\s*(?:lakh|crore)\b/i;
const SENTENCE_BREAK = /(?<=\.)\s+(?=[A-Z])/;

/** The largest amount in a sentence that is a price, or null. */
function priceIn(sentence: string): number | null {
  const amounts = [...sentence.matchAll(AMOUNT)]
    .filter((a) => !CHANGE_BEFORE.test(sentence.slice(Math.max(0, a.index - 20), a.index)))
    .filter((a) => !THRESHOLD_BEFORE.test(sentence.slice(Math.max(0, a.index - 20), a.index)))
    .filter((a) => !PREVIOUS_BEFORE.test(sentence.slice(Math.max(0, a.index - 20), a.index)))
    .filter((a) => !ROUND_AFTER.test(sentence.slice(a.index + a[0].length)))
    .map((a) => Number(a[1]!.replace(/,/g, '')))
    .filter(Number.isFinite);
  return amounts.length > 0 ? Math.max(...amounts) : null;
}

/**
 * Pull per-bhori prices out of news prose such as "cutting the price of 22-carat gold by Tk 3,266 per
 * bhori to Tk 228,031". Amounts that size a change ("by Tk 3,266"), mark a threshold ("below Tk 2 lakh"),
 * give the old price ("down from Tk 202,079") or are round lakh figures are not prices. For each karat
 * the first mention that states a price wins (later ones are usually past prices). The price is the
 * largest amount between that mention and the next mention or the end of its sentence; if that sentence
 * has none, the next sentence counts when it names no karat ("… back below Tk 2 lakh per bhori. It has
 * been set at Tk 199,454").
 */
export function extractBhoriPrices(text: string): Record<Metal, Map<Karat, number>> {
  const out: Record<Metal, Map<Karat, number>> = { gold: new Map(), silver: new Map() };
  const mentions = [...text.matchAll(MENTION)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    metal: ((m.groups!.m1 ?? m.groups!.m2 ?? m.groups!.m3 ?? m.groups!.m4)?.toLowerCase() ?? null) as Metal | null,
    karat: (m.groups!.k1 || m.groups!.k2 ? `${m.groups!.k1 ?? m.groups!.k2}k` : 'traditional') as Karat,
  }));
  // A bare karat continues a list that named the metal earlier in the same sentence: "22-carat silver
  // sells at Tk 3,208 per bhori, 21-carat at Tk 3,091, …". Otherwise it only bounds the mention before it.
  mentions.forEach((m, i) => {
    const prev = mentions[i - 1];
    if (m.metal === null && prev?.metal && !SENTENCE_BREAK.test(text.slice(prev.end, m.start))) m.metal = prev.metal;
  });

  mentions.forEach((mention, i) => {
    if (mention.metal === null || out[mention.metal].has(mention.karat)) return;
    const [sentence = '', next] = text.slice(mention.end, mentions[i + 1]?.start ?? text.length).split(SENTENCE_BREAK);
    const price = priceIn(sentence) ?? (next !== undefined && !/carat|karat|traditional/i.test(next) ? priceIn(next) : null);
    if (price !== null) out[mention.metal].set(mention.karat, price);
  });
  return out;
}
