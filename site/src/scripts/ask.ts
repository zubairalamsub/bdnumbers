// The "Ask the site" panel (components/AskButton.astro): sends the question to the AI Search public
// /chat/completions endpoint and shows the answer as it streams in, with the pages it came from.
import { pageLang } from '../lib/prefs';
import { MAX_SOURCES, askBody, cleanQuery, rankPages, sseEvents, type SearchChunk } from '../lib/search';

const TIMEOUT_MS = 45_000;

function setup(panel: HTMLElement): void {
  const lang = pageLang();
  const endpoint = panel.dataset.endpoint ?? '';
  const form = panel.querySelector('form');
  const input = panel.querySelector<HTMLInputElement>('input[name="q"]');
  const status = panel.querySelector<HTMLElement>('[data-ask-status]');
  const answer = panel.querySelector<HTMLElement>('[data-ask-answer]');
  const sources = panel.querySelector<HTMLElement>('[data-ask-sources]');
  const list = panel.querySelector<HTMLElement>('[data-ask-list]');
  const all = panel.querySelector<HTMLAnchorElement>('[data-ask-all]');
  if (!form || !input || !status || !answer || !sources || !list || !all) return;
  let current: AbortController | null = null;

  const say = (key: 'loading' | 'error' | 'busy' | 'offline' | 'empty' | null) => {
    status.textContent = key ? (panel.dataset[key] ?? '') : '';
    status.hidden = key === null;
  };

  function showSources(chunks: readonly SearchChunk[], question: string): void {
    const hits = rankPages(chunks, question, lang).slice(0, MAX_SOURCES);
    list!.replaceChildren(
      ...hits.map((hit) => {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.href = hit.href;
        link.textContent = hit.title;
        if (hit.lang !== lang) link.lang = hit.lang;
        li.append(link);
        return li;
      }),
    );
    all!.href = `${form!.getAttribute('action')}?q=${encodeURIComponent(question)}`;
    sources!.hidden = hits.length === 0;
  }

  async function ask(question: string): Promise<void> {
    current?.abort();
    const controller = (current = new AbortController());
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    answer!.textContent = '';
    answer!.hidden = true;
    sources!.hidden = true;
    say('loading');
    try {
      const res = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: askBody(question, lang),
        signal: controller.signal,
      });
      if (res.status === 429) return say('busy');
      if (!res.ok || !res.body) return say('error');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        const parsed = sseEvents(buffer + decoder.decode(value, { stream: !done }) + (done ? '\n\n' : ''));
        buffer = parsed.rest;
        for (const event of parsed.events) {
          if (event.data === '[DONE]') continue;
          const data: unknown = JSON.parse(event.data);
          if (event.event === 'chunks') {
            if (Array.isArray(data)) showSources(data as SearchChunk[], question);
            continue;
          }
          const text = (data as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content;
          if (text) {
            say(null);
            answer!.hidden = false;
            answer!.textContent += text;
          }
        }
        if (done) break;
      }
      if (answer!.hidden) say('empty');
    } catch {
      if (controller !== current) return; // a newer question replaced this one
      say(navigator.onLine ? 'error' : 'offline');
    } finally {
      clearTimeout(timer);
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const question = cleanQuery(input.value);
    if (question) void ask(question);
  });
}

const panel = document.querySelector<HTMLElement>('[data-ask]');
if (panel) {
  if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover')) setup(panel);
  else {
    // Browsers without the popover attribute: the button opens the search page instead.
    const open = document.querySelector<HTMLElement>('[data-ask-open]');
    open?.addEventListener('click', () => location.assign(open.dataset.searchUrl ?? '/search'));
  }
}
