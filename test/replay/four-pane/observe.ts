/** @file Pair a screenshot with each pane's independent xterm buffer and renderer. */
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {captureAreas, type Surface} from './captures';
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
      const buffer = term.buffer.active;
      const {theme = {}} = term.options;
      const lines = Array.from({length: term.rows}, (_, i) =>
        buffer.getLine(buffer.viewportY + i)?.translateToString(true)
      );
      return {
        webgl: Boolean(view.webglAddon),
        dpr: devicePixelRatio,
        fontSize: term.options.fontSize,
        background: theme.background,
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

// This command is separate from samplePanes: metering and banner reads need
// stable references, while ordinary pane snapshots must leave the page alone.
function register(host: Element) {
  const key = Object.getOwnPropertyNames(host).find((name) => name.startsWith('__reactFiber$'));
  if (!key) throw new Error('Terminal fibre missing');
  // SAFETY: the discovered property belongs to React's mounted fibre chain.
  let node = (host as Element & Record<string, Fiber | undefined>)[key];
  while (node) {
    if (node.stateNode?.term) {
      globalThis.measuredPanes ??= new WeakMap();
      globalThis.measuredPanes.set(host, node.stateNode.term);
      return;
    }
    node = node.return;
  }
  throw new Error('No mounted terminal');
}

/** Example: registerPaneTerminals(page) gives metering access to the four mounted terminals. */
export async function registerPaneTerminals(page: Page) {
  const panes = await page.locator('.term_wrapper:visible').all();
  for (const pane of panes) {
    const rect = await pane.boundingBox();
    if (isOnScreen(rect)) await pane.evaluate(register);
  }
}

/** Example: an off-screen mounted tab at x=-200 is excluded from visible pane samples. */
export const isOnScreen = (area: {x: number} | null): area is {x: number} => area !== null && area.x >= 0;

/** Example: samplePanes(page) checks the original terminals after returning from an over-cap tab. */
export async function samplePanes(page: Page) {
  const panes = await page.locator('.term_wrapper:visible').all();
  const active = await Promise.all(
    panes.map(async (pane) => {
      const rect = await pane.boundingBox();
      if (!isOnScreen(rect)) return;
      return pane.evaluate(observe);
    })
  );
  return active.filter((pane) => pane !== undefined);
}

/** Example: captureEvidence(run, folder, 'initial') writes only on-screen pane crops. */
export async function captureEvidence(surface: Surface, folder: string, label: string) {
  const areas = await surface.page.locator('.term_wrapper:visible').evaluateAll((elements) =>
    elements.map((element) => {
      const {x, y, width, height} = element.getBoundingClientRect();
      // Sample the visible pane even if xterm's canvas extends beyond the splitter
      // during a resize. Inset the edge by one CSS pixel to omit border rounding.
      return {x: x + 1, y: y + 1, width: width - 2, height: height - 2};
    })
  );
  const visibleAreas = areas.filter((area) => isOnScreen(area));
  if (visibleAreas.length !== 4) throw new Error('Expected four capture areas');
  const images = await captureAreas(surface, visibleAreas);
  return Promise.all(
    images.map(async (png, index) => {
      await writeFile(path.join(folder, `${label}-${index}.png`), png);
      return createHash('sha256').update(png).digest('hex');
    })
  );
}
