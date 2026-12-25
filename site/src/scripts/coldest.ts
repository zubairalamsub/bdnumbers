// The lowest-temperature page: once the build's data is older than REFRESH_MS, fetch the division cities
// (latest.json) and the other districts (districts.json) again and redraw the ranking with the same
// helpers the build used. If either fetch fails the page keeps what it has.
import { dhakaDate, formatDate, relativeTime, type DistrictWeatherResponse, type LatestResponse } from '@bdnumbers/shared';
import { CITY_TEMP_KEYS, headlineHtml, rankColdest, rowsHtml } from '../lib/coldest';
import { pageLang, readDigits } from '../lib/prefs';
import { REFRESH_MS } from '../lib/view';

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null; // offline or API down
  }
}

export function setupColdest(root: HTMLElement): void {
  const lang = pageLang();
  const api = document.body.dataset.api ?? '';
  const headline = root.querySelector<HTMLElement>('[data-coldest-headline]');
  const rows = root.querySelector<HTMLElement>('[data-coldest-rows]');
  const empty = root.querySelector<HTMLElement>('[data-coldest-empty]');
  const updated = root.querySelector<HTMLElement>('[data-coldest-updated] [data-ago]');
  const today = document.querySelector<HTMLElement>('[data-coldest-today] [data-date]');
  let lastFetch = Date.parse(root.dataset.generated ?? '') || 0;

  async function refresh(): Promise<void> {
    const [latest, districts] = await Promise.all([
      getJson<LatestResponse>(`${api}/api/latest.json?keys=${encodeURIComponent(CITY_TEMP_KEYS.join(','))}`),
      getJson<DistrictWeatherResponse>(`${api}/api/weather/districts.json`),
    ]);
    if (!latest || !districts) return;
    const coldest = rankColdest(latest.series, districts);
    if (coldest.rows.length === 0) return;
    const digits = readDigits(lang);
    if (headline) {
      headline.innerHTML = headlineHtml(coldest, lang, digits);
      headline.hidden = false;
    }
    if (rows) rows.innerHTML = rowsHtml(coldest, lang, digits);
    if (empty) empty.hidden = true;
    if (updated && districts.generated_at) {
      updated.dataset.ago = districts.generated_at;
      updated.setAttribute('datetime', districts.generated_at);
      updated.textContent = relativeTime(districts.generated_at, lang, digits);
      updated.hidden = false;
    }
    // A page left open past midnight moves to the new day.
    const day = dhakaDate();
    if (today && today.dataset.date !== day) {
      today.dataset.date = day;
      today.setAttribute('datetime', day);
      today.textContent = formatDate(day, lang, digits);
    }
  }

  function maybeRefresh(): void {
    if (document.visibilityState !== 'visible' || Date.now() - lastFetch < REFRESH_MS) return;
    lastFetch = Date.now();
    void refresh();
  }

  maybeRefresh();
  setInterval(maybeRefresh, 60_000);
  document.addEventListener('visibilitychange', maybeRefresh);
}
