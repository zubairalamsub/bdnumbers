import type { Point } from '@bdnumbers/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tcbMarketPrices } from '../src/sources/tcbMarketPrices';
import { candidateItems, checkDates, parsePercent, priceCandidates, readOcrTable } from '../src/sources/tcbOcrParse';
import { parseTcbList } from '../src/sources/tcbParse';
import { deskew, extractJpegs, findGrid, parsePgm, skewAngle, type Gray } from '../src/sources/tcbPdf';
import { env } from './env';
import listHtml from './fixtures/tcb-daily-rmps-2026-12-30.html?raw';
import ocrRows from './fixtures/tcb-ocr-rows-2026-12-29.json';
import storedJson from './fixtures/tcb-stored-2026-11-29.json';
import { html, mockFetch, resetStorage, seedPoints } from './helpers';

vi.mock('../src/sources/tcbPdf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/sources/tcbPdf')>()),
  ocrTcbPdf: vi.fn(async () => ocrRows),
}));

const ROWS = ocrRows as string[][];
const STORED = storedJson as Record<string, number>;
const stored = (key: string, date: string) => STORED[`${key}|${date}`];
const values = (points: Point[]) => Object.fromEntries(points.map((p) => [p.series_key, p.value]));

describe('reading OCR digits', () => {
  it('reads Bengali digits, the Latin 8 OCR gives for ৪, and a comma misread as a digit', () => {
    expect(priceCandidates('১৩০')).toEqual([130]);
    expect(priceCandidates('8৮')).toEqual([48]);
    expect(priceCandidates('১,০১৫')).toEqual([1015]);
    expect(priceCandidates('১৯৭০০')).toEqual([19700, 1700]);
    expect(priceCandidates('৮৯১৫০০')).toEqual([891500, 89500]);
    expect(priceCandidates('রি')).toEqual([]);
  });

  it('reads a change percent whatever the sign and decimal point turned into', () => {
    expect(parsePercent('(+)৬.২৫')).toBe(6.25);
    expect(parsePercent('()৬.২৫')).toBe(6.25);
    expect(parsePercent('(-)৭:88')).toBe(7.44);
    expect(parsePercent('(+)-০০')).toBe(0);
    expect(parsePercent('(+)১৬-.০০')).toBe(16);
    expect(parsePercent('৮)৯.৬৮')).toBe(9.68);
    expect(parsePercent('... (০)৪.২৯')).toBe(4.29);
    expect(parsePercent('#DIV/0!')).toBeNull();
    expect(parsePercent('%101৬/০!')).toBeNull();
  });

  it('matches OCR-mangled names to catalog items, by unit too', () => {
    expect(candidateItems('মুরগা ব্রেয়লার)', 'প্রাত কোজ')[0]?.id).toBe('chicken_broiler');
    expect(candidateItems('সয়াবিন তেল (বোতল)', '২ লিটার')[0]?.id).toBe('soybean_oil_2l');
    expect(candidateItems('চাল সুগন্ধী (পোলাও)', 'প্রতি কেজি প্যাঃ')[0]?.id).toBe('rice_aromatic_packet');
    expect(candidateItems('আলু (পুরাতন)', 'প্রীতি কেজি')[0]?.id).toBe('potato');
  });

  it('compares against a week and a month before', () => {
    expect(checkDates('2026-12-29')).toEqual(['2026-12-22', '2026-11-29']);
    expect(checkDates('2027-03-30')).toEqual(['2027-03-23']); // no 30 February
  });
});

describe('readOcrTable', () => {
  it('stores the rows that check out against the printed changes and stored prices', () => {
    const { points, accepted, skipped } = readOcrTable(ROWS, '2026-12-29', stored);
    const v = values(points);
    expect(accepted).toHaveLength(56);
    expect(v).toMatchObject({
      tcb_rice_coarse_min: 48,
      tcb_rice_coarse_max: 55,
      tcb_soybean_oil_5l_min: 1015,
      tcb_lentil_small_min: 140,
      tcb_cardamom_min: 4800,
      tcb_cardamom_max: 5600,
      tcb_hilsa_min: 1000,
      tcb_hilsa_max: 2400,
      tcb_potato_min: 25,
      tcb_ms_rod_40_max: 88000,
      tcb_egg_max: 48,
    });
    expect(points.every((p) => p.date === '2026-12-29')).toBe(true);
    expect(points[0]!.meta).toMatchObject({ method: 'ocr' });
    // Cumin's month-ago price and clove's prices were misread, so the checks reject them.
    expect(accepted).not.toContain('cumin');
    expect(accepted).not.toContain('clove');
    expect(skipped.some((s) => s.startsWith('জরা'))).toBe(true);
  });

  it('needs two checks, so with nothing stored only rows with both printed changes pass', () => {
    const { accepted } = readOcrTable(ROWS, '2026-12-29', () => undefined);
    expect(accepted).toHaveLength(50);
    expect(accepted).not.toContain('rice_aromatic'); // no year-ago price on the sheet
  });

  it('reads the split rice rows and builds fine rice from both halves', () => {
    const { points, accepted, skipped } = readOcrTable(ROWS, '2026-12-29', stored);
    const v = values(points);
    expect(v).toMatchObject({
      tcb_rice_nazir_min: 80,
      tcb_rice_nazir_max: 90,
      tcb_rice_paijam_min: 52,
      tcb_rice_paijam_max: 60,
      tcb_rice_fine_min: 66,
      tcb_rice_fine_max: 90,
    });
    // আটাশ's maximum was read as "০", so medium rice, which needs both halves, isn't written.
    expect(accepted).not.toContain('rice_atash');
    expect(v).not.toHaveProperty('tcb_rice_medium_min');
    expect(skipped).toContain('চাল (মাঝারী)(আটাশ): checks failed');
    // No row is matched to the combined items themselves.
    expect(accepted).not.toContain('rice_fine');
    expect(accepted).not.toContain('rice_medium');
  });

  it('checks a row against the change table, which repeats prices that moved this week', () => {
    // মিনিকেট has no month- or year-ago price yet; only the change table vouches for it.
    const { points, accepted } = readOcrTable(ROWS, '2026-12-29', () => undefined);
    expect(accepted).toContain('rice_miniket');
    expect(values(points)).toMatchObject({ tcb_rice_miniket_min: 66, tcb_rice_miniket_max: 80 });
    // With the table's copy misread, the two readings disagree and the row is skipped.
    const rows = ROWS.map((r, i) => (i > 69 && r[0] === 'চাল সরু (মিনিকেট)' ? [r[0], r[1]!, '৬৮', ...r.slice(3)] : r));
    expect(readOcrTable(rows, '2026-12-29', () => undefined).accepted).not.toContain('rice_miniket');
  });

  it('skips a row when one digit of today\'s price is misread', () => {
    const rows = ROWS.map((r) => (r[0] === 'চিনি' ? ['চিনি', r[1]!, r[2]!, '১৪০', ...r.slice(4)] : r));
    const { accepted, skipped } = readOcrTable(rows, '2026-12-29', stored);
    expect(accepted).not.toContain('sugar');
    expect(skipped).toContain('চিনি: checks failed');
  });

  it('skips a row whose week-ago price disagrees with what was stored', () => {
    const bad: Record<string, number> = { ...STORED, 'tcb_sugar_min|2026-12-22': 108, 'tcb_sugar_max|2026-12-22': 110 };
    const { accepted } = readOcrTable(ROWS, '2026-12-29', (k, d) => bad[`${k}|${d}`]);
    expect(accepted).not.toContain('sugar');
  });
});

describe('scanned PDF plumbing', () => {
  it('finds the JPEG page images in a PDF', () => {
    const jpeg = [0xff, 0xd8, 1, 2, 3, 0xff, 0xd9];
    const pdf = new Uint8Array([
      ...Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /XObject /Filter /DCTDecode /Length 7 >>\nstream\n', 'latin1'),
      ...jpeg,
      ...Buffer.from('\nendstream\nendobj\n2 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n', 'latin1'),
    ]);
    expect(extractJpegs(pdf).map((j) => [...j])).toEqual([jpeg]);
  });

  it('reads a PGM and finds table rules, not columns of digits', () => {
    const W = 400;
    const H = 300;
    const data = new Uint8Array(W * H).fill(255);
    const ink = (x: number, y: number) => (data[y * W + x] = 0);
    for (const y of [20, 80, 140, 200, 260]) for (let x = 20; x <= 380; x++) ink(x, y);
    for (const x of [20, 140, 260, 380]) for (let y = 20; y <= 260; y++) ink(x, y);
    // "Digits": short vertical strokes stacked in one column, as a column of numbers looks.
    for (const y0 of [40, 100, 160, 220]) for (let y = y0; y < y0 + 25; y++) ink(200, y);
    const pgm = new Uint8Array([...Buffer.from(`P5\n# test\n${W} ${H}\n255\n`, 'latin1'), ...data]);

    const img: Gray = parsePgm(pgm);
    expect([img.width, img.height]).toEqual([W, H]);
    const grid = findGrid(img);
    expect(grid.rows.map((b) => b[0])).toEqual([20, 80, 140, 200, 260]);
    expect(grid.cols.map((b) => b[0])).toEqual([20, 140, 260, 380]);
  });

  it('levels a page scanned a degree askew before looking for the rules', () => {
    const W = 800;
    const H = 600;
    const data = new Uint8Array(W * H).fill(255);
    // Rules running 1.2° downhill to the right, 2 px thick, as an askew scan shows them.
    const t = Math.tan((1.2 * Math.PI) / 180);
    for (const y0 of [60, 160, 260, 360, 460])
      for (let x = 40; x <= 760; x++)
        for (const d of [0, 1]) data[Math.round(y0 + (x - 400) * t + d) * W + x] = 0;
    const img: Gray = { width: W, height: H, data };

    expect(() => findGrid(img)).toThrow(/table rules/);
    expect(skewAngle(img)).toBeCloseTo(1.2, 1);
    expect(findGrid(deskew(img)).rows).toHaveLength(5);

    // Sheared instead: level rows, columns leaning 0.8° right going down.
    const sheared = new Uint8Array(W * H).fill(255);
    const s = Math.tan((0.8 * Math.PI) / 180);
    for (const y of [60, 160, 260, 360, 460]) for (let x = 40; x <= 760; x++) sheared[y * W + x] = 0;
    for (const x0 of [40, 300, 560, 760])
      for (let y = 60; y <= 460; y++)
        for (const d of [0, 1]) sheared[y * W + Math.round(x0 + (y - 300) * s + d)] = 0;
    const shearedImg: Gray = { width: W, height: H, data: sheared };
    expect(skewAngle(shearedImg, 'rows')).toBeCloseTo(0, 1);
    expect(skewAngle(shearedImg, 'cols')).toBeCloseTo(0.8, 1);
    // Upright again: each column rule is back to its 2 px.
    expect(findGrid(deskew(shearedImg)).cols.map(([a, b]) => b - a)).toEqual([1, 1, 1, 1]);
    // A level page is left as it is.
    const level: Gray = { width: W, height: H, data: new Uint8Array(W * H).fill(255) };
    for (let x = 40; x <= 760; x++) level.data[300 * W + x] = 0;
    expect(deskew(level)).toBe(level);
  });

  it('lists the scanned PDFs TCB posts now', () => {
    const files = parseTcbList(listHtml);
    expect(files[0]).toEqual({
      url: expect.stringMatching(/^https:\/\/objectstorage\..*\.pdf$/),
      kind: 'pdf',
      date: '2026-12-29',
    });
  });
});

describe('tcbMarketPrices on a scanned PDF', () => {
  beforeEach(async () => {
    await resetStorage();
    const seed: Point[] = Object.entries(STORED).map(([k, value]) => {
      const [series_key, date] = k.split('|') as [string, string];
      return { series_key, date, value };
    });
    await seedPoints(seed);
  });
  afterEach(() => vi.restoreAllMocks());

  it('OCRs the newest PDF and checks it against the stored prices', async () => {
    const pdfUrl = parseTcbList(listHtml)[0]!.url;
    mockFetch({
      'https://tcb.gov.bd/pages/daily-rmps': html(listHtml),
      [pdfUrl]: () => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }),
    });
    const warnings: string[] = [];
    const points = await tcbMarketPrices.fetch(env, { warn: (m) => warnings.push(m) });
    expect(points).toHaveLength(114);
    expect(values(points)).toMatchObject({ tcb_sugar_min: 105, tcb_sugar_max: 110 });
    expect(warnings.join()).toMatch(/TCB scan rows skipped: .*জরা/);
  });
});
