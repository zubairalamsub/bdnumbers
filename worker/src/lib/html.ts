import { HTMLRewriter, type ElementHandlers, type TextChunk } from 'html-rewriter-wasm';
import { cleanText, decodeEntities } from './text';

export { cleanText, decodeEntities, describePage } from './text';

export interface Anchor {
  href: string;
  text: string;
}

/**
 * Collects table cells, element text and attributes in a single pass of lol-html, the streaming parser
 * behind Cloudflare's HTMLRewriter (here its WebAssembly build), so selectors behave as they did on Workers.
 *
 * Register what you need, then `await run(html)`; the returned arrays fill in during the run.
 */
export class Extractor {
  private readonly rewriter = new Handlers();
  private readonly finalizers: Array<() => void> = [];

  /** Every table matching `selector`, as rows of cell text (th and td, in document order). */
  tables(selector: string): string[][][] {
    const tables: string[][][] = [];
    const startCell = () => {
      tables.at(-1)?.at(-1)?.push('');
    };
    const appendText = (chunk: TextChunk) => {
      const row = tables.at(-1)?.at(-1);
      if (row && row.length > 0) row[row.length - 1] += chunk.text;
    };
    this.rewriter
      .on(selector, { element: () => void tables.push([]) })
      .on(`${selector} tr`, { element: () => void tables.at(-1)?.push([]) })
      .on(`${selector} th`, { element: startCell, text: appendText })
      .on(`${selector} td`, { element: startCell, text: appendText });
    this.finalizers.push(() => {
      for (const table of tables) for (const row of table) row.forEach((cell, i) => (row[i] = cleanText(cell)));
    });
    return tables;
  }

  /** Text content of every element matching `selector`. */
  text(selector: string): string[] {
    const out: string[] = [];
    this.rewriter.on(selector, {
      element: () => void out.push(''),
      text: (chunk) => {
        if (out.length > 0) out[out.length - 1] += chunk.text;
      },
    });
    this.finalizers.push(() => out.forEach((t, i) => (out[i] = cleanText(t))));
    return out;
  }

  /** Value of attribute `name` on every element matching `selector` that has it. */
  attrs(selector: string, name: string): string[] {
    const out: string[] = [];
    this.rewriter.on(selector, {
      element: (el) => {
        const value = el.getAttribute(name);
        if (value !== null) out.push(decodeEntities(value).trim());
      },
    });
    return out;
  }

  /** href and text of every anchor matching `selector`. */
  anchors(selector: string): Anchor[] {
    const out: Anchor[] = [];
    this.rewriter.on(selector, {
      element: (el) => void out.push({ href: decodeEntities(el.getAttribute('href') ?? '').trim(), text: '' }),
      text: (chunk) => {
        const last = out.at(-1);
        if (last) last.text += chunk.text;
      },
    });
    this.finalizers.push(() => out.forEach((a) => (a.text = cleanText(a.text))));
    return out;
  }

  async run(html: string): Promise<void> {
    await this.rewriter.run(html);
    for (const finalize of this.finalizers) finalize();
  }
}

/** Handlers registered up front, then applied to one document (a wasm rewriter is single-use). */
class Handlers {
  private readonly handlers: Array<[selector: string, handlers: ElementHandlers]> = [];

  on(selector: string, handlers: ElementHandlers): this {
    this.handlers.push([selector, handlers]);
    return this;
  }

  async run(html: string): Promise<void> {
    const rewriter = new HTMLRewriter(() => {});
    try {
      for (const [selector, handlers] of this.handlers) rewriter.on(selector, handlers);
      await rewriter.write(new TextEncoder().encode(html));
      await rewriter.end();
    } finally {
      rewriter.free();
    }
  }
}
