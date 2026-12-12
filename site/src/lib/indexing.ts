/**
 * Whether pages built in bulk from data (one per prayer-time district or market item) are offered to
 * search engines. AdSense's review found the site low-value while those pages and the phone pages made up
 * nearly all of it, so they are noindex and out of the sitemap until AdSense approves; they stay on the
 * site for visitors either way. Set to true after approval.
 */
export const INDEX_GENERATED_PAGES = false;

/**
 * Whether phone pages that compare shops (see MIN_SHOPS_TO_INDEX in phones.ts), and the brand pages that
 * list them, are offered to search engines. On since 12 Dec 2026: with every bulk page hidden, search
 * brought almost no visitors, and a price compared across shops is the most useful thing the site has for
 * someone searching. Phone pages with a single shop stay noindex whatever this says.
 */
export const INDEX_PHONE_PAGES = true;
