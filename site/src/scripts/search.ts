// The search page: reads ?q=, asks the site's Cloudflare AI Search public endpoint for matching pages
// (no key: the endpoint is public and allows any origin) and lists them. One request per page load; the
// form is a plain GET to this page, so results have a URL and the back button works.
import { pageLang } from '../lib/prefs';
import { cleanQuery, rankPages, searchBody, type SearchChunk, type SearchHit } from '../lib/search';

const TIMEOUT_MS = 15_000;

function setup(root: HTMLElement): void {
  const lang = pageLang();
  const endpoint = root.dataset.endpoint ?? '';
  const input = root.querySelector<HTMLInputElement>('input[name="q"]');
  const status = root.querySelector<HTMLElement>('[data-search-status]');
  const list = root.querySelector<HTMLElement>('[data-search-results]');
  const hints = root.querySelector<HTMLElement>('[data-search-hints]');
  const retry = root.querySelector<HTMLButtonElement>('[data-search-retry]');
  const template = root.querySelector<HTMLTemplateElement>('template');
  if (!input || !status || !list || !template) return;

  const query = cleanQuery(new URLSearchParams(location.search).get('q') ?? '');
  input.value = query;
  if (!query) return; // the hints stay

  const say = (key: 'loading' | 'results' | 'none' | 'error' | 'busy' | 'offline') => {
    status.textContent = (root.dataset[key] ?? '').replace('{q}', query);
    status.dataset.state = key;
  };

  function show(hits: SearchHit[]): void {
    list!.replaceChildren(
      ...hits.map((hit) => {
        const li = template!.content.firstElementChild!.cloneNode(true) as HTMLElement;
        const link = li.querySelector('a')!;
        link.href = hit.href;
        link.textContent = hit.title;
        li.querySelector('[data-hit-url]')!.textContent = `${location.host}${hit.href}`;
        const snippet = li.querySelector<HTMLElement>('[data-hit-snippet]')!;
        snippet.textContent = hit.snippet;
        snippet.hidden = !hit.snippet;
        if (hit.lang !== lang) for (const el of [link, snippet]) el.lang = hit.lang;
        return li;
      }),
    );
  }

  async function run(): Promise<void> {
    say('loading');
    list!.replaceChildren();
    if (hints) hints.hidden = true;
    if (retry) retry.hidden = true;
    try {
      const res = await fetch(`${endpoint}/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: searchBody(query),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 429) return fail('busy'); // the public endpoint's rate limit, or the month's query allowance
      if (!res.ok) return fail('error');
      const data = (await res.json()) as { success?: boolean; result?: { chunks?: SearchChunk[] } };
      if (data.success === false || !Array.isArray(data.result?.chunks)) return fail('error');
      const hits = rankPages(data.result.chunks, query, lang);
      show(hits);
      say(hits.length > 0 ? 'results' : 'none');
      if (hits.length === 0 && hints) hints.hidden = false;
    } catch {
      fail(navigator.onLine ? 'error' : 'offline');
    }
  }

  function fail(key: 'error' | 'busy' | 'offline'): void {
    say(key);
    if (retry) retry.hidden = false;
    if (hints) hints.hidden = false;
  }

  retry?.addEventListener('click', () => void run());
  void run();
}

const root = document.querySelector<HTMLElement>('[data-search]');
if (root) setup(root);
