import type { Category, LatestEntry, LatestResponse } from '@bdnumbers/shared';
import { describe, expect, it } from 'vitest';
import { shareSvg } from './og';
import { shareCaption, shareCard, shareImageName } from './share';

const entry = (key: string, category: Category, value: number, date: string, prev: number | null, o: Partial<LatestEntry> = {}): LatestEntry => ({
  key,
  name_bn: key,
  name_en: key,
  unit: '',
  category,
  source_name: '',
  source_url: '',
  value,
  date,
  fetched_at: null,
  checked_at: null,
  stale: false,
  overridden: false,
  meta: null,
  change: {
    prev: prev === null ? null : { from: prev, date: '2026-12-12', abs: value - prev, pct: ((value - prev) / prev) * 100 },
    d7: null,
    d30: null,
    y1: null,
  },
  ...o,
});

// Built at 11:17 in Dhaka on 14 December.
const latest = (series: LatestEntry[]): LatestResponse => ({ generated_at: '2026-12-14T05:17:04.072Z', series });

const FULL = [
  entry('usd_bdt_avg', 'fx', 124.75, '2026-12-13', 124.74),
  entry('gold_22k', 'gold', 209427, '2026-12-05', 208000),
  entry('silver_22k', 'silver', 3383, '2026-12-05', 3383),
  entry('lpg_12kg', 'lpg', 2135, '2026-12-03', 2100),
  entry('dse_dsex', 'stock', 5628.17, '2026-12-13', 5638.45),
];

describe('daily share card', () => {
  it('shows a move only when the number is dated today or yesterday', () => {
    const card = shareCard('en', latest(FULL));
    expect(card.dateText).toBe('14 Dec 2026');
    expect(card.rows.map((r) => r.label)).toEqual(['US dollar', 'Saudi riyal', 'Gold · 22 carat', 'Silver · 22 carat', 'LPG · 12 kg', 'DSEX']);
    const row = (key: string) => card.rows.find((r) => r.key === key)!;
    expect(row('usd_bdt_avg')).toMatchObject({ value: 'Tk 124.75', change: { dir: 'up', amount: '0.01 (0.01%)' }, status: '' });
    // Gold last moved nine days ago: the card says since when, not "up".
    expect(row('gold_22k')).toMatchObject({ value: 'Tk 2,09,427', change: null, status: 'since 5 Dec' });
    expect(row('dse_dsex')).toMatchObject({ value: '5,628.17', change: { dir: 'down', amount: '10.28 (0.18%)' } });
  });

  it('works the riyal out from the dollar, and calls a move too small to show no move', () => {
    const riyal = shareCard('en', latest(FULL)).rows[1]!;
    expect(riyal).toMatchObject({ value: 'Tk 33.27', change: null, status: 'unchanged' });
    const jump = shareCard('en', latest([entry('usd_bdt_avg', 'fx', 124.75, '2026-12-13', 123.25)])).rows[1]!;
    expect(jump.change).toEqual({ dir: 'up', amount: '0.40 (1.22%)' });
  });

  it('leaves out a number that is missing or stale, and says which', () => {
    const card = shareCard('bn', latest([FULL[0]!, entry('gold_22k', 'gold', 209427, '2026-11-01', null, { stale: true })]));
    expect(card.rows.map((r) => r.key)).toEqual(['usd_bdt_avg', 'usd_bdt_avg/3.75']);
    expect(card.leftOut).toEqual(['সোনা · ২২ ক্যারেট', 'রুপা · ২২ ক্যারেট', 'এলপিজি · ১২ কেজি', 'ডিএসইএক্স']);
  });

  it('writes the caption from the same rows, in Bengali digits, ending with the link', () => {
    const card = shareCard('bn', latest(FULL));
    expect(shareCaption('bn', card).split('\n')).toEqual([
      'আজকের রেট ও দাম · ১৪ ডিসেম্বর ২০২৬',
      '',
      '💵 ডলার: ১২৪.৭৫ টাকা ▲ ০.০১ (০.০১%)',
      '🇸🇦 সৌদি রিয়াল: ৩৩.২৭ টাকা',
      '🥇 সোনা (২২ ক্যারেট): ২,০৯,৪২৭ টাকা/ভরি',
      '🥈 রুপা (২২ ক্যারেট): ৩,৩৮৩ টাকা/ভরি',
      '🔥 এলপিজি (১২ কেজি): ২,১৩৫ টাকা',
      '📈 ডিএসইএক্স: ৫,৬২৮.১৭ ▼ ১০.২৮ (০.১৮%)',
      '',
      'সব দাম, ইতিহাস ও ক্যালকুলেটর: https://bdrate.fyi/',
      '',
      '#ডলাররেট #সোনারদাম #বাংলাদেশ',
    ]);
    expect(shareCaption('en', shareCard('en', latest(FULL)))).toContain('https://bdrate.fyi/en');
    expect(shareImageName('bn', card)).toBe('bdrate-2026-12-14-bn.png');
  });

  it('draws one triangle per move on a 1080×1350 image', () => {
    const svg = shareSvg(shareCard('bn', latest(FULL)));
    expect(svg).toContain('width="1080" height="1350"');
    expect(svg.match(/<polygon/g)).toHaveLength(2);
  });
});
