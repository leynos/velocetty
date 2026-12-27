/** @file Pair a screenshot with each pane's independent xterm buffer and renderer. */
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import path from 'node:path';
import {createHash} from 'node:crypto';

declare global {
  var measuredPanes: WeakMap<Element, Terminal> | undefined;
}

type Mounted = {term?: Terminal; webglAddon?: object; canvasAddon?: object};
type Fiber = {stateNode?: Mounted; return?: Fiber};

// Playwright serializes this callback, so it must close over no runtime imports.
function observe(host: Element) {
  const key = Object.getOwnPropertyNames(host).find((name) => name.startsWith('__reactFiber$'));
  if (!key) throw new Error('Terminal fibre missing');
  // SAFETY: Consult the private link only after discovering the React-owned key.
  let node = (host as Element & Record<string, Fiber | undefined>)[key];
  while (node) {
    const view = node.stateNode;
    if (view?.term) {
      const term = view.term;
      globalThis.measuredPanes ??= new WeakMap();
      globalThis.measuredPanes.set(host, term);
      const buffer = term.buffer.active;
      const lines = Array.from({length: term.rows}, (_, i) =>
        buffer.getLine(buffer.viewportY + i)?.translateToString(true)
      );
      return {
        webgl: Boolean(view.webglAddon),
        canvas: Boolean(view.canvasAddon),
        dom: Boolean(host.querySelector('.xterm-rows')),
        cols: term.cols,
        rows: term.rows,
        cursor: [buffer.cursorX, buffer.cursorY],
        scrollback: buffer.baseY,
        lines
      };
    }
    node = node.return;
  }
  throw new Error('No mounted terminal');
}

/** Example: samplePanes(page) checks the original terminals after returning from an over-cap tab. */
export async function samplePanes(page: Page) {
  const panes = await page.locator('.term_wrapper:visible').all();
  const active = await Promise.all(
    panes.map(async (pane) => {
      const rect = await pane.boundingBox();
      if (!rect || rect.x < 0) return;
      return pane.evaluate(observe);
    })
  );
  return active.filter((pane) => pane !== undefined);
}

/** Example: retain each terminal crop independently of its buffer digest. */
export async function pictures(page: Page, folder: string, label: string) {
  const panes = page.locator('.term_wrapper:visible');
  const results = [];
  for (const index of [0, 1, 2, 3]) {
    const png = await panes.nth(index).screenshot({path: path.join(folder, label + '-' + index + '.png')});
    results.push(createHash('sha256').update(png).digest('hex'));
  }
  return results;
}
