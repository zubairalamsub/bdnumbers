import { describe, expect, it } from 'vitest';
import { CHUNKS_WANTED, MAX_HITS, MAX_QUERY, askBody, cleanQuery, pageOf, rankPages, searchBody, sseEvents, type SearchChunk } from './search';

const chunk = (path: string, score: number, title?: string, description?: string): SearchChunk => ({
  score,
  item: { key: `https://bdrate.fyi${path}`, metadata: title ? { title, description, language: path.startsWith('/en') ? 'en' : 'bn' } : null },
});

describe('cleanQuery', () => {
  it('trims, single-spaces and caps the length', () => {
    expect(cleanQuery('  dollar \n  rate ')).toBe('dollar rate');
    expect(cleanQuery('   ')).toBe('');
    expect(cleanQuery('x'.repeat(300))).toHaveLength(MAX_QUERY);
  });
});

describe('searchBody', () => {
  it('asks for the query as one user message', () => {
    expect(JSON.parse(searchBody('সোনার দাম'))).toEqual({
      messages: [{ role: 'user', content: 'সোনার দাম' }],
      ai_search_options: { retrieval: { max_num_results: CHUNKS_WANTED } },
    });
  });
});

describe('pageOf', () => {
  it('splits a crawled URL into path and language', () => {
    expect(pageOf('https://bdrate.fyi/gold-price-today')).toEqual({ path: '/gold-price-today', lang: 'bn' });
    expect(pageOf('https://bdrate.fyi/en/mobile-price/samsung-galaxy-a57-5g')).toEqual({ path: '/mobile-price/samsung-galaxy-a57-5g', lang: 'en' });
    expect(pageOf('https://bdrate.fyi/en')).toEqual({ path: '/', lang: 'en' });
    expect(pageOf('https://bdrate.fyi/')).toEqual({ path: '/', lang: 'bn' });
    expect(pageOf('https://bdrate.fyi/weather/?x=1#top')).toEqual({ path: '/weather', lang: 'bn' });
    // A page whose slug merely starts with "en".
    expect(pageOf('https://bdrate.fyi/energy')).toEqual({ path: '/energy', lang: 'bn' });
  });
  it('turns away anything that is not a page of this site', () => {
    expect(pageOf('https://bdrate.fyi.example.com/x')).toBeNull();
    expect(pageOf('https://example.com/dollar-rate-today')).toBeNull();
    expect(pageOf('javascript:alert(1)')).toBeNull();
  });
});

describe('rankPages', () => {
  it('lists each page once, linked in the reader’s language with that language’s title', () => {
    const hits = rankPages(
      [
        chunk('/mobile-price/samsung-galaxy-a57-5g', 1, 'Samsung Galaxy A57 5G-এর দাম বাংলাদেশে | bdrate.fyi', 'bn description'),
        chunk('/en/mobile-price/samsung-galaxy-a57-5g', 0.84, 'Samsung Galaxy A57 5G price in Bangladesh | bdrate.fyi', 'en description'),
        chunk('/mobile-price/samsung-galaxy-a57-5g', 0.72, 'Samsung Galaxy A57 5G-এর দাম বাংলাদেশে | bdrate.fyi'),
      ],
      'Samsung Galaxy A57',
      'en',
    );
    expect(hits).toEqual([
      { href: '/en/mobile-price/samsung-galaxy-a57-5g', title: 'Samsung Galaxy A57 5G price in Bangladesh', snippet: 'en description', lang: 'en' },
    ]);
  });

  it('shows the other language’s title when only that version matched', () => {
    const [hit] = rankPages([chunk('/gold-price-today', 0.9, 'আজকের সোনার দাম | bdrate.fyi', 'বাজুস')], 'gold', 'en');
    expect(hit).toEqual({ href: '/en/gold-price-today', title: 'আজকের সোনার দাম', snippet: 'বাজুস', lang: 'bn' });
  });

  it('puts the page the query names above pages that only link to it', () => {
    // As the instance answered "dollar rate" on 30 Dec 2026: currency pages' link lists scored highest.
    const hits = rankPages(
      [
        chunk('/en/currency/japanese-yen', 1, 'Japanese Yen rate today: Tk 0.7710 | bdrate.fyi'),
        chunk('/en/currency/euro', 0.993, 'Euro rate today: Tk 133.34 | bdrate.fyi'),
        chunk('/en/guides/dollar-rate-explained', 0.967, 'How the dollar rate is set: bid, ask and the average rate'),
        chunk('/en/dollar-rate-today', 0.894, 'Dollar rate today: Tk 125.52 | bdrate.fyi'),
        chunk('/en/dollar-rate-today', 0.794, 'Dollar rate today: Tk 125.52 | bdrate.fyi'),
        chunk('/en/dollar-rate-today', 0.793, 'Dollar rate today: Tk 125.52 | bdrate.fyi'),
        chunk('/en/guides/dollar-rate-explained', 0.689, 'How the dollar rate is set: bid, ask and the average rate'),
        chunk('/en/dollar-rate-today', 0.67, 'Dollar rate today: Tk 125.52 | bdrate.fyi'),
      ],
      'dollar rate',
      'en',
    );
    expect(hits.map((h) => h.href)).toEqual(['/en/dollar-rate-today', '/en/guides/dollar-rate-explained', '/en/currency/japanese-yen', '/en/currency/euro']);
  });

  it('matches Bengali words in titles', () => {
    const hits = rankPages(
      [chunk('/silver-price-today', 0.9, 'আজকের রুপার দাম | bdrate.fyi'), chunk('/gold-price-today', 0.8, 'আজকের সোনার দাম | bdrate.fyi')],
      'সোনার দাম',
      'bn',
    );
    expect(hits.map((h) => h.href)).toEqual(['/gold-price-today', '/silver-price-today']);
  });

  it('skips foreign URLs, the search page and malformed chunks, and caps the list', () => {
    const many = Array.from({ length: 15 }, (_, i) => chunk(`/mobile-price/phone-${i}`, 0.5 - i / 100, `Phone ${i}`));
    const hits = rankPages(
      [
        { score: 1, item: { key: 'https://evil.example/x', metadata: { title: 'x' } } },
        chunk('/search', 1, 'Search'),
        { score: 1 } as unknown as SearchChunk,
        ...many,
      ],
      'phone',
      'bn',
    );
    expect(hits).toHaveLength(MAX_HITS);
    expect(hits[0]?.href).toBe('/mobile-price/phone-0');
  });

  it('falls back to the path when a page has no title', () => {
    expect(rankPages([chunk('/weather', 0.5)], 'rain', 'bn')).toEqual([{ href: '/weather', title: '/weather', snippet: '', lang: 'bn' }]);
  });
});

describe('askBody', () => {
  it('streams, and asks for an answer in the page’s language', () => {
    const bn = JSON.parse(askBody('আজ সোনার দাম কত?', 'bn'));
    expect(bn.stream).toBe(true);
    expect(bn.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
    expect(bn.messages[0].content).toContain('Answer in Bengali');
    expect(bn.messages[1].content).toBe('আজ সোনার দাম কত?');
    expect(JSON.parse(askBody('gold?', 'en')).messages[0].content).toContain('Answer in English');
  });
});

describe('sseEvents', () => {
  it('splits complete events and keeps the unfinished tail', () => {
    const { events, rest } = sseEvents('event: chunks\ndata: [{"score":1}]\n\ndata: {"choices":[{"delta":{"content":"Tk"}}]}\n\ndata: {"cho');
    expect(events).toEqual([
      { event: 'chunks', data: '[{"score":1}]' },
      { event: null, data: '{"choices":[{"delta":{"content":"Tk"}}]}' },
    ]);
    expect(rest).toBe('data: {"cho');
  });
  it('reads CRLF line ends and the closing [DONE], and skips comment-only blocks', () => {
    expect(sseEvents(': ping\r\n\r\ndata: [DONE]\r\n\r\n')).toEqual({ events: [{ event: null, data: '[DONE]' }], rest: '' });
  });
  it('gives nothing until an event is complete', () => {
    expect(sseEvents('data: {"a"')).toEqual({ events: [], rest: 'data: {"a"' });
  });
});
