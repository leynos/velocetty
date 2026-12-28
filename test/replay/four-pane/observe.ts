/** @file Pair a screenshot with each pane's independent xterm buffer and renderer. */
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {captureAreas, type Surface} from './captures';
import {createHash} from 'node:crypto';

declare global {
  var measuredPanes: WeakMap<Element, Terminal> | undefined;
  var fourPaneMount: (host: Element) => {view: Mounted; term: Terminal};
  var fourPaneGeneration: (view: Mounted) => number;
  var fourPaneTerminalGenerations: WeakMap<object, number> | undefined;
  var nextFourPaneTerminalGeneration: number | undefined;
}

type Mounted = {term?: Terminal; props?: {uid?: string}; webglAddon?: object; canvasAddon?: object};
type Fiber = {stateNode?: Mounted; return?: Fiber};

// Playwright serializes this callback, so it must close over no runtime imports.
function observe(host: Element) {
  const {view, term} = globalThis.fourPaneMount(host);
  const uid = view.props?.uid;
  if (!uid) throw new Error('Terminal UID missing');
  const generation = globalThis.fourPaneGeneration(view);
  const buffer = term.buffer.active;
  const {theme = {}} = term.options;
  const lines = Array.from({length: term.rows}, (_, i) =>
    buffer.getLine(buffer.viewportY + i)?.translateToString(true)
  );
  return {
    uid,
    generation,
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

// This command is separate from samplePanes: metering and banner reads need
// stable references, while snapshots only keep weak identity records.
function register(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  globalThis.measuredPanes ??= new WeakMap();
  globalThis.measuredPanes.set(host, term);
}

/** Example: registerPaneTerminals(page) gives metering access to the four mounted terminals. */
export async function registerPaneTerminals(page: Page) {
  await page.evaluate(installPaneReaders);
  const panes = await page.locator('.term_wrapper:visible').all();
  for (const pane of panes) {
    const rect = await pane.boundingBox();
    if (isOnScreen(rect)) await pane.evaluate(register);
  }
}

/** Example: an off-screen mounted tab at x=-200 is excluded from visible pane samples. */
export const isOnScreen = (area: {x: number} | null): area is {x: number} => area !== null && area.x >= 0;

// Install in the page realm because evaluate cannot capture the runner's WeakMap.
function installPaneReaders() {
  globalThis.fourPaneMount = (host: Element) => {
    const key = Object.getOwnPropertyNames(host).find((name) => name.startsWith('__reactFiber$'));
    if (!key) throw new Error('Terminal fibre missing');
    // SAFETY: Consult the private link only after discovering the React-owned key.
    let node = (host as Element & Record<string, Fiber | undefined>)[key];
    while (node) {
      const view = node.stateNode;
      if (view?.term) {
        return {view, term: view.term};
      }
      node = node.return;
    }
    throw new Error('No mounted terminal');
  };
  globalThis.fourPaneGeneration = (view: Mounted) => {
    globalThis.fourPaneTerminalGenerations ??= new WeakMap();
    let generation = globalThis.fourPaneTerminalGenerations.get(view);
    if (generation === undefined) {
      generation = (globalThis.nextFourPaneTerminalGeneration ?? 0) + 1;
      globalThis.nextFourPaneTerminalGeneration = generation;
      globalThis.fourPaneTerminalGenerations.set(view, generation);
    }
    return generation;
  };
}

/** Example: samplePanes(page) checks the original terminals after returning from an over-cap tab. */
export async function samplePanes(page: Page) {
  await page.evaluate(installPaneReaders);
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

/** Example: capturePaneScreens(surface) returns one pixel frame for each visible terminal grid. */
export async function capturePaneScreens(surface: Surface) {
  const areas = await surface.page.locator('.term_wrapper:visible').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const screen = element.querySelector('.xterm-screen');
      if (!screen) return [];
      const {x, y, width, height} = screen.getBoundingClientRect();
      return x < 0 || width <= 0 || height <= 0 ? [] : [{x, y, width, height}];
    })
  );
  if (areas.length !== 4) throw new Error('Expected four visible terminal raster frames');
  return captureAreas(surface, areas);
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
