// Site search: turns what Cloudflare AI Search returns (chunks of crawled pages) into a list of pages.
// Used in the browser by scripts/search.ts, so it imports nothing that reads process.env.
import type { Lang } from '@bdnumbers/shared';

/** The part of an AI Search chunk this site reads. `item.key` is the crawled page's URL. */
export interface SearchChunk {
  score: number;
  item: { key: string; metadata?: { title?: string; description?: string; language?: string } | null };
}

export interface SearchHit {
  /** Link to the page in the reader's language. */
  href: string;
  title: string;
  /** The page's meta description, which carries today's number; may be empty. */
  snippet: string;
  /** Language the title and snippet are written in (the other language when only that version matched). */
  lang: Lang;
}

const ORIGIN = 'https://bdrate.fyi';
/** Longest query sent; longer input is cut. */
export const MAX_QUERY = 100;
/** Chunks asked for: several chunks of one page come back, and both language versions of it. */
export const CHUNKS_WANTED = 30;
export const MAX_HITS = 10;

const localePath = (lang: Lang, path: string) => (lang === 'bn' ? path : path === '/' ? '/en' : `/en${path}`);

/** What a search box value becomes before it is sent: trimmed, single-spaced, at most MAX_QUERY characters. */
export function cleanQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY).trim();
}

/** The body for POST <endpoint>/search. */
export function searchBody(query: string): string {
  return JSON.stringify({
    messages: [{ role: 'user', content: query }],
    ai_search_options: { retrieval: { max_num_results: CHUNKS_WANTED } },
  });
}

/** Pages listed under an answer in the "Ask the site" panel. */
export const MAX_SOURCES = 3;

/**
 * The body for POST <endpoint>/chat/completions: the question, with instructions that keep the answer
 * short, in the page's language and tied to what the site's pages say. Streamed, since an answer takes
 * several seconds.
 */
export function askBody(question: string, lang: Lang): string {
  return JSON.stringify({
    stream: true,
    messages: [
      {
        role: 'system',
        content:
          'You answer questions for readers of bdrate.fyi using only the pages you are given. ' +
          `Answer in ${lang === 'bn' ? 'Bengali' : 'English'}, in plain text without Markdown, in at most three short sentences, ` +
          'with the figure and its date when there is one. If the pages do not answer the question, say so and do not guess.',
      },
      { role: 'user', content: question },
    ],
  });
}

/**
 * Complete server-sent events in a buffer, and the unfinished tail to keep for the next read. The chat
 * endpoint sends one "chunks" event (the retrieved chunks, a JSON array), then unnamed events carrying
 * chat.completion.chunk JSON, then "[DONE]".
 */
export function sseEvents(buffer: string): { events: Array<{ event: string | null; data: string }>; rest: string } {
  const blocks = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  const events = blocks.flatMap((block) => {
    const lines = block.split('\n');
    const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? null;
    return data ? [{ event, data }] : [];
  });
  return { events, rest };
}

/** A crawled URL as a page path without the language prefix, or null if it isn't a page of this site. */
export function pageOf(key: string): { path: string; lang: Lang } | null {
  if (key !== ORIGIN && !key.startsWith(`${ORIGIN}/`)) return null;
  const path = (key.slice(ORIGIN.length).split(/[?#]/)[0] ?? '').replace(/\/+$/, '') || '/';
  if (path === '/en') return { path: '/', lang: 'en' };
  if (path.startsWith('/en/')) return { path: path.slice(3), lang: 'en' };
  return { path, lang: 'bn' };
}

const words = (text: string) => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
const cleanTitle = (title: string) => title.replace(/\s*\|\s*bdrate\.fyi\s*$/i, '').trim();

/**
 * Pages for a query, best first. Chunks are grouped by page, with the Bengali and English versions of a
 * page counted as one and linked in the reader's language. A page ranks by its best chunk, lifted when
 * the query's words are in its title and when more of its chunks matched: every page ends with the same
 * list of links, and without this the page a query names loses to pages that merely link to it.
 */
export function rankPages(chunks: readonly SearchChunk[], query: string, lang: Lang): SearchHit[] {
  const wanted = words(query);
  const pages = new Map<string, { best: number; count: number; meta: Partial<Record<Lang, { title: string; snippet: string }>> }>();
  for (const chunk of chunks) {
    if (typeof chunk?.item?.key !== 'string' || typeof chunk.score !== 'number') continue;
    const page = pageOf(chunk.item.key);
    if (!page || page.path === '/search') continue;
    const entry = pages.get(page.path) ?? { best: 0, count: 0, meta: {} };
    entry.best = Math.max(entry.best, chunk.score);
    entry.count += 1;
    const title = cleanTitle(String(chunk.item.metadata?.title ?? ''));
    if (title && !entry.meta[page.lang]) entry.meta[page.lang] = { title, snippet: String(chunk.item.metadata?.description ?? '').trim() };
    pages.set(page.path, entry);
  }
  return [...pages.entries()]
    .map(([path, entry]) => {
      const titleWords = new Set(Object.values(entry.meta).flatMap((m) => words(m.title)));
      const inTitle = wanted.length > 0 ? wanted.filter((w) => titleWords.has(w)).length / wanted.length : 0;
      const shownLang: Lang = entry.meta[lang] ? lang : lang === 'bn' ? 'en' : 'bn';
      const shown = entry.meta[shownLang];
      return {
        rank: entry.best + 0.3 * inTitle + 0.04 * Math.min(entry.count - 1, 4),
        hit: { href: localePath(lang, path), title: shown?.title ?? path, snippet: shown?.snippet ?? '', lang: shown ? shownLang : lang },
      };
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_HITS)
    .map((p) => p.hit);
}
