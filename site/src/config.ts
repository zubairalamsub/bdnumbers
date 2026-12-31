export const SITE_URL = 'https://bdrate.fyi';
export const SITE_NAME = 'bdrate.fyi';

/** The Worker API the build reads from and the browser refreshes against. Override with API_BASE at build time. */
// Build-time only (reads process.env): never import this file from browser scripts.
export const API_BASE = (process.env.API_BASE ?? 'https://api.bdrate.fyi').replace(/\/+$/, '');

// Optional services, all off unless set as build-time environment variables in Cloudflare Pages
// (Settings → Variables and Secrets). They are public identifiers, not secrets.
const env = (name: string) => (process.env[name] ?? '').trim();
/**
 * The public endpoint of the site's Cloudflare AI Search instance (AI Search → the instance → Public
 * endpoint), which the search page posts queries to from the browser. It needs no key and is rate limited
 * by Cloudflare. Set SEARCH_ENDPOINT to point at another instance or a custom domain.
 */
export const SEARCH_ENDPOINT = (env('SEARCH_ENDPOINT') || 'https://c30701fa-ca04-4674-b9eb-60b49977d939.search.ai.cloudflare.com').replace(/\/+$/, '');
/** OneSignal web push app ID: turns on the "notify me" buttons (free plan). */
export const ONESIGNAL_APP_ID = env('ONESIGNAL_APP_ID');
/** Buttondown newsletter username: turns on the daily-digest sign-up form (free plan). */
export const BUTTONDOWN_USERNAME = env('BUTTONDOWN_USERNAME');
/**
 * Google AdSense publisher ID (ca-pub-…) and ad slot. The ID alone adds the site-ownership meta tag,
 * the ads.txt line and the ads section of /privacy (what AdSense review needs); with the slot as well,
 * the home page, the mobile price page and each number page get one lazily loaded ad.
 */
export const ADSENSE_CLIENT = env('ADSENSE_CLIENT');
export const ADSENSE_SLOT = env('ADSENSE_SLOT');
/**
 * Adsterra banner (300×250), shown in the same slot while AdSense is not configured. Both values come from
 * the banner code Adsterra gives for the ad unit, which is two scripts: the key is the `key` in the first
 * one's `atOptions`, the src is the second one's `src` (an https URL on a host Adsterra picks, ending in
 * the key). Setting them also adds the ads section of /privacy. Adsterra provides no ads.txt line.
 */
export const ADSTERRA_KEY = adsterra('ADSTERRA_KEY', /^[0-9a-z]{16,64}$/i);
export const ADSTERRA_SRC = adsterra('ADSTERRA_SRC', /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w./-]+$/i);
/**
 * A second Adsterra banner (320×50), near the top of each page that has the ad slot: a separate ad unit,
 * whose code has the same two parts as the one above.
 */
export const ADSTERRA_TOP_KEY = adsterra('ADSTERRA_TOP_KEY', /^[0-9a-z]{16,64}$/i);
export const ADSTERRA_TOP_SRC = adsterra('ADSTERRA_TOP_SRC', /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w./-]+$/i);
/**
 * Adsterra social bar, on the same pages: its code is a single script; this is that script's src (one that
 * starts with `//` is read as https).
 */
export const ADSTERRA_SOCIAL_SRC = adsterra('ADSTERRA_SOCIAL_SRC', /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w./-]+$/i);
/** The values end up in a script on every number page, so a value that is not what it should be fails the build. */
function adsterra(name: string, shape: RegExp): string {
  const value = env(name).replace(/^\/\//, 'https://');
  if (value && !shape.test(value)) throw new Error(`${name} does not look right: "${value}"`);
  return value;
}
/** The contact address on /about, /privacy and security.txt (forwarded by Cloudflare Email Routing). */
export const CONTACT_EMAIL = env('CONTACT_EMAIL') || 'contact@bdrate.fyi';
