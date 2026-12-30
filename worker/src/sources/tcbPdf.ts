// Reads TCB's daily price list from a scanned PDF (TCB has posted scans instead of XLSX files since
// December 2026). Node-only: it runs `djpeg` (libjpeg-turbo-progs) to turn each page's JPEG into raw
// grayscale pixels and `tesseract` (with the Bengali model) to read the table cells, both of which
// must be installed on the host. The pure parts (JPEG extraction, PGM parsing, grid finding) are
// exported for tests.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ParseError } from '../lib/errors';

const run = promisify(execFile);

/** The JPEG images embedded in a PDF (`/Filter /DCTDecode` streams), in file order. */
export function extractJpegs(pdf: Uint8Array): Uint8Array[] {
  const text = Buffer.from(pdf).toString('latin1');
  const images: Uint8Array[] = [];
  const streamRe = /stream\r?\n/g;
  for (let m = streamRe.exec(text); m !== null; m = streamRe.exec(text)) {
    const dictStart = text.lastIndexOf('obj', m.index);
    if (dictStart < 0 || !/\/DCTDecode/.test(text.slice(dictStart, m.index))) continue;
    const start = m.index + m[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    // The JPEG runs from its SOI marker to the last EOI marker before "endstream".
    const eoi = text.lastIndexOf('\xff\xd9', end);
    if (text.startsWith('\xff\xd8', start) && eoi > start) images.push(pdf.slice(start, eoi + 2));
    streamRe.lastIndex = end;
  }
  return images;
}

export interface Gray {
  width: number;
  height: number;
  /** One byte per pixel, row by row, 0 = black. */
  data: Uint8Array;
}

/** Parse a binary (P5) PGM image, as `djpeg -grayscale -pnm` writes it. */
export function parsePgm(buf: Uint8Array): Gray {
  const fields: string[] = [];
  let pos = 0;
  const isSpace = (b: number) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
  while (fields.length < 4 && pos < buf.length) {
    if (buf[pos] === 0x23) {
      while (pos < buf.length && buf[pos] !== 0x0a) pos++;
    } else if (isSpace(buf[pos]!)) {
      pos++;
    } else {
      let field = '';
      while (pos < buf.length && !isSpace(buf[pos]!)) field += String.fromCharCode(buf[pos++]!);
      fields.push(field);
    }
  }
  const [magic, w, h, max] = fields;
  if (magic !== 'P5' || max !== '255') throw new ParseError(`not an 8-bit P5 PGM (${fields.join(' ')})`);
  const width = Number(w);
  const height = Number(h);
  const data = buf.subarray(pos + 1, pos + 1 + width * height);
  if (data.length !== width * height) throw new ParseError('PGM is truncated');
  return { width, height, data };
}

/** A band of pixels, inclusive at both ends. */
export type Band = readonly [start: number, end: number];

export interface Grid {
  /** Horizontal rule lines, top to bottom. */
  rows: Band[];
  /** Vertical rule lines, left to right. */
  cols: Band[];
}

const DARK = 140;

/**
 * How far the page's rules lean, in degrees (within ±3°): for `rows`, positive when level rules run
 * downhill to the right; for `cols`, positive when upright rules lean right going down. It is the
 * angle at which the dark pixels pile up into the sharpest lines, as they do when the rules lie true.
 * The two are measured apart because some scans are sheared, not turned: level rows, leaning columns.
 */
export function skewAngle(img: Gray, axis: 'rows' | 'cols' = 'rows'): number {
  const { width: W, height: H, data } = img;
  // Every second pixel along the rules is plenty. Not every second one across them: then true would
  // pile everything into the even lines and win on that alone.
  const along: number[] = [];
  const across: number[] = [];
  const rows = axis === 'rows';
  for (let y = 0; y < H; y += rows ? 1 : 2) {
    for (let x = 0; x < W; x += rows ? 2 : 1) {
      if (data[y * W + x]! < DARK) {
        along.push(rows ? x : y);
        across.push(rows ? y : x);
      }
    }
  }
  const span = rows ? W : H;
  const bins = new Float64Array((rows ? H : W) + 2 * span);
  const score = (deg: number): number => {
    const t = Math.tan((deg * Math.PI) / 180);
    bins.fill(0);
    for (let i = 0; i < along.length; i++) bins[Math.round(across[i]! - along[i]! * t) + span]! += 1;
    let s = 0;
    for (const b of bins) s += b * b;
    return s;
  };
  // Starting from the middle, so a page with nothing to line up (every angle scoring the same) stays.
  const best = (mid: number, reach: number, step: number): number => {
    let bestDeg = mid;
    let bestScore = score(mid);
    for (let d = mid - reach; d <= mid + reach + 1e-9; d += step) {
      const s = score(d);
      if (s > bestScore) {
        bestScore = s;
        bestDeg = d;
      }
    }
    return bestDeg;
  };
  return Math.round(best(best(0, 3, 0.1), 0.1, 0.01) * 100) / 100;
}

/**
 * The page with its rows made level and its columns upright, white where that brings in space from
 * off the page; as it is if both are already within 0.05°. Two small shears, which for angles this
 * small also undo a turn.
 */
export function deskew(img: Gray, rowAngle = skewAngle(img, 'rows'), colAngle = skewAngle(img, 'cols')): Gray {
  if (Math.abs(rowAngle) < 0.05 && Math.abs(colAngle) < 0.05) return img;
  const { width: W, height: H, data } = img;
  const a = Math.tan((rowAngle * Math.PI) / 180);
  const b = Math.tan((colAngle * Math.PI) / 180);
  const cx = W / 2;
  const cy = H / 2;
  const out = new Uint8Array(W * H).fill(255);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.round(x + (y - cy) * b);
      const sy = Math.round(y + (x - cx) * a);
      if (sx >= 0 && sx < W && sy >= 0 && sy < H) out[y * W + x] = data[sy * W + sx]!;
    }
  }
  return { width: W, height: H, data: out };
}

/**
 * The table's rule lines. A line is a row (or column) with many pixels in long dark runs: grid lines
 * run for hundreds of pixels, while text and stacked digits never form runs longer than a glyph.
 */
export function findGrid(img: Gray): Grid {
  const { width: W, height: H, data } = img;
  const dark = (x: number, y: number) => data[y * W + x]! < DARK;

  // Pixels in dark runs at least `minRun` long (bridging gaps of up to 3 px), for each row or column.
  const runProfile = (horizontal: boolean, minRun: number, from: number, to: number): number[] => {
    const n = horizontal ? H : W;
    const profile = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      let start = -1;
      let gap = 0;
      for (let j = from; j <= to + 1; j++) {
        const on = j <= to && (horizontal ? dark(j, i) : dark(i, j));
        if (on) {
          if (start < 0) start = j;
          gap = 0;
        } else if (start >= 0 && (++gap > 3 || j > to)) {
          const length = j - gap - start + 1;
          if (length >= minRun) profile[i]! += length;
          start = -1;
          gap = 0;
        }
      }
    }
    return profile;
  };

  const rows = bands(runProfile(true, 150, 0, W - 1), W * 0.35);
  if (rows.length < 3) throw new ParseError(`TCB scan: only ${rows.length} table rules found`);
  const top = rows[0]![0];
  const bottom = rows.at(-1)![1];
  const cols = bands(runProfile(false, 80, top, bottom), (bottom - top) * 0.3);
  return { rows, cols };
}

/** Runs of indexes whose profile reaches `min`, merging runs closer than 9 px (one thick or doubled rule). */
function bands(profile: number[], min: number): Band[] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= profile.length; i++) {
    const on = i < profile.length && profile[i]! >= min;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      const last = out.at(-1);
      if (last && start - last[1] <= 8) last[1] = i - 1;
      else out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

/** The cell between two rules, inset past the rule lines and padded with white for the OCR engine. */
function cellImage(img: Gray, x0: number, x1: number, y0: number, y1: number): Uint8Array {
  const pad = 20;
  const w = x1 - x0;
  const h = y1 - y0;
  const outW = w + 2 * pad;
  const header = Buffer.from(`P5\n${outW} ${h + 2 * pad}\n255\n`, 'latin1');
  const pixels = Buffer.alloc(outW * (h + 2 * pad), 255);
  for (let y = 0; y < h; y++) {
    const from = (y0 + y) * img.width + x0;
    pixels.set(img.data.subarray(from, from + w), (y + pad) * outW + pad);
  }
  return Buffer.concat([header, pixels]);
}

/**
 * OCR every table cell of a scanned TCB price list. Returns the table's rows in page order, each a
 * list of cell texts (left to right); rows thinner than a line of text are skipped.
 */
export async function ocrTcbPdf(pdf: Uint8Array): Promise<string[][]> {
  const jpegs = extractJpegs(pdf);
  if (jpegs.length === 0) throw new ParseError('TCB PDF has no scanned page images');
  const dir = await mkdtemp(join(tmpdir(), 'tcb-ocr-'));
  try {
    const table: string[][] = [];
    for (const [page, jpeg] of jpegs.entries()) {
      const jpegPath = join(dir, `p${page}.jpg`);
      await writeFile(jpegPath, jpeg);
      const { stdout } = await run('djpeg', ['-grayscale', '-pnm', jpegPath], {
        encoding: 'buffer',
        maxBuffer: 64 << 20,
      });
      // Some days' pages went through the scanner a degree or so askew, which leaves no rule level.
      const img = deskew(parsePgm(stdout));
      const grid = findGrid(img);

      const files: string[] = [];
      const cells: [row: number, col: number][] = [];
      for (let r = 0; r + 1 < grid.rows.length; r++) {
        const y0 = grid.rows[r]![1] + 5;
        const y1 = grid.rows[r + 1]![0] - 4;
        if (y1 - y0 < 18) continue;
        for (let c = 0; c + 1 < grid.cols.length; c++) {
          const x0 = grid.cols[c]![1] + 6;
          const x1 = grid.cols[c + 1]![0] - 5;
          if (x1 - x0 < 10) continue;
          const file = join(dir, `p${page}r${r}c${c}.pgm`);
          await writeFile(file, cellImage(img, x0, x1, y0, y1));
          files.push(file);
          cells.push([r, c]);
        }
      }
      if (files.length === 0) continue;
      const list = join(dir, `p${page}.txt`);
      await writeFile(list, files.join('\n') + '\n');
      // One tesseract process per page reads every cell as a single text line; its output separates
      // the images with form feeds, so empty cells keep their place.
      const { stdout: text } = await run('tesseract', [list, 'stdout', '-l', 'ben', '--psm', '7'], {
        encoding: 'utf8',
        maxBuffer: 16 << 20,
        timeout: 240_000,
      });
      const pages = text.split('\f');
      const rows = new Map<number, string[]>();
      cells.forEach(([r, c], i) => {
        const row = rows.get(r) ?? [];
        row[c] = (pages[i] ?? '').trim().replace(/\s+/g, ' ');
        rows.set(r, row);
      });
      for (const row of rows.values()) table.push(Array.from(row, (cell) => cell ?? ''));
    }
    return table;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Read a file, for scripts that OCR a saved PDF. */
export async function ocrTcbPdfFile(path: string): Promise<string[][]> {
  return ocrTcbPdf(new Uint8Array(await readFile(path)));
}
