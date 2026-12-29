/** @file Pair a screenshot with each pane's independent xterm buffer and renderer. */
import type {Terminal} from '@xterm/xterm';
import type {Locator, Page} from 'playwright';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {renderExpectedGlyphCells} from './glyph-reference';
import {
  captureNativeAreas,
  nativeArea,
  captureAreas,
  captureGlyphPixels,
  type PaneFrame,
  type Surface
} from './captures';
import {createHash} from 'node:crypto';
import {insetCaptureArea} from './geometry';
import {workloadNames} from './continuity';
import {
  assessSelectedGlyphs,
  missingGlyphEvidence,
  selectGlyphProbe,
  type GlyphState,
  type SelectedGlyphEvidence
} from './selected-glyph';

declare global {
  var fourPaneMount: (host: Element) => {view: Mounted; term: Terminal};
  var fourPaneGeneration: (view: Mounted) => number;
  var fourPaneTerminalGenerations: WeakMap<object, number> | undefined;
  var nextFourPaneTerminalGeneration: number | undefined;
}

type Mounted = {term?: Terminal; props?: {uid?: string}; webglAddon?: object; canvasAddon?: object};
type Fiber = {stateNode?: Mounted; return?: Fiber};

export type PaneRegistration = Readonly<{index: number; host: Locator}>;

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
    fontFamily: term.options.fontFamily,
    fontWeight: term.options.fontWeight,
    fontWeightBold: term.options.fontWeightBold,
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

function requireMounted(host: Element) {
  globalThis.fourPaneMount(host);
}

/** Example: registerPaneTerminals(page) returns stable, visible handles for mounted terminals. */
export async function registerPaneTerminals(page: Page): Promise<readonly PaneRegistration[]> {
  await page.evaluate(installPaneReaders);
  const panes = await page.locator('.term_wrapper:visible').all();
  const registered: PaneRegistration[] = [];
  for (const [index, pane] of panes.entries()) {
    const rect = await pane.boundingBox();
    if (isOnScreen(rect)) {
      await pane.evaluate(requireMounted);
      registered.push({index, host: pane});
    }
  }
  return registered;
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

async function visibleScreenAreas(page: Page) {
  return page.locator('.term_wrapper:visible').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const screen = element.querySelector('.xterm-screen');
      if (!screen) return [];
      const {x, y, width, height} = screen.getBoundingClientRect();
      return x < 0 || width <= 0 || height <= 0 ? [] : [{x, y, width, height}];
    })
  );
}

/** Example: capturePaneFrames(surface) pairs each raster with its CSS grid area. */
export async function capturePaneFrames(surface: Surface): Promise<PaneFrame[]> {
  const areas = await visibleScreenAreas(surface.page);
  if (areas.length !== 4) throw new Error('Expected four visible terminal raster frames');
  const frames = await captureAreas(surface, areas);
  return frames.map((png, index) => ({png, screen: areas[index] ?? {x: 0, y: 0, width: 0, height: 0}}));
}

/** Example: capturePaneScreens(surface) returns one pixel frame for each visible terminal grid. */
export async function capturePaneScreens(surface: Surface) {
  const frames = await capturePaneFrames(surface);
  return frames.map(({png}) => png);
}

/** Capture known marker glyphs for the four current panes without sending input. */
export async function captureSelectedGlyphEvidence(
  surface: Surface,
  states: readonly GlyphState[],
  requestedMarkers?: readonly (string | undefined)[]
): Promise<SelectedGlyphEvidence[]> {
  const {evidence} = await captureSelectedGlyphFrames(surface, states, requestedMarkers);
  return evidence;
}

/** Example: retain the very same PNGs passed to captureGlyphPixels for a failed restore. */
export async function captureSelectedGlyphFrames(
  surface: Surface,
  states: readonly GlyphState[],
  requestedMarkers?: readonly (string | undefined)[]
): Promise<{frames: PaneFrame[]; evidence: SelectedGlyphEvidence[]}> {
  let frames: PaneFrame[] = [];
  const selections = [0, 1, 2, 3].map((pane) => {
    const state = states.at(pane);
    return state
      ? selectGlyphProbe({state, pane, requested: requestedMarkers?.at(pane)})
      : {
          status: 'incomplete' as const,
          pane,
          workload: workloadNames[pane] ?? workloadNames[0],
          reason: 'Pane state is missing'
        };
  });
  const probes = selections.flatMap((selection) => (selection.status === 'ready' ? [selection.probe] : []));
  if (probes.length === 0) {
    const evidence = selections.map((selection) =>
      selection.status === 'ready'
        ? missingGlyphEvidence({pane: selection.probe.pane, reason: 'No selected glyph capture was available'})
        : missingGlyphEvidence({pane: selection.pane, reason: selection.reason})
    );
    return {evidence, frames};
  }

  try {
    const [areas, zoom] = await Promise.all([
      visibleScreenAreas(surface.page),
      surface.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()),
      surface.page.evaluate(installPaneReaders)
    ]);
    if (areas.length !== 4) throw new Error('Expected four visible terminal raster frames');
    const native = areas.map((area) => nativeArea(area, zoom));
    const requests = probes.map((probe) => ({
      probe,
      width: native[probe.pane].width,
      height: native[probe.pane].height,
      screenHeight: areas[probe.pane].height
    }));
    // A caption can change while Chromium encodes the frame. Require the
    // same buffer marker on both sides of the capture before scoring ink.
    const before = await surface.page.evaluate(renderExpectedGlyphCells, requests);
    const pixels = await captureNativeAreas(surface.app, native);
    frames = pixels.map((png, index) => ({png, screen: areas[index]}));
    const after = await surface.page.evaluate(renderExpectedGlyphCells, requests);
    const references = before.map((reference, index) => (reference.valid ? after[index] : reference));
    const {results} = await captureGlyphPixels(
      (callback, panes) => surface.app.evaluate(callback, panes),
      frames,
      probes,
      references
    );
    const evidence = selections.map((selection) => {
      if (selection.status === 'incomplete') {
        return missingGlyphEvidence({pane: selection.pane, reason: selection.reason});
      }
      const captured = results.find(({pane}) => pane === selection.probe.pane);
      if (!captured?.valid) {
        const failed = missingGlyphEvidence({
          pane: selection.probe.pane,
          reason: captured?.reason ?? 'Selected glyph pixels are missing'
        });
        return {
          ...failed,
          uid: selection.probe.uid,
          generation: selection.probe.generation,
          marker: selection.probe.marker,
          frameSha256: captured?.frameSha256 ?? null
        };
      }
      return assessSelectedGlyphs({
        probe: selection.probe,
        captures: captured.cells,
        frameSha256: captured.frameSha256
      });
    });
    return {evidence, frames};
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const evidence = selections.map((selection) => {
      if (selection.status === 'incomplete') {
        return missingGlyphEvidence({pane: selection.pane, reason: selection.reason});
      }
      const failed = missingGlyphEvidence({pane: selection.probe.pane, reason: error.message});
      return {
        ...failed,
        uid: selection.probe.uid,
        generation: selection.probe.generation,
        marker: selection.probe.marker
      };
    });
    return {evidence, frames};
  }
}

/** Example: captureEvidence(run, folder, 'initial') writes only on-screen pane crops. */
export async function captureEvidence(surface: Surface, folder: string, label: string) {
  const areas = await surface.page.locator('.term_wrapper:visible').evaluateAll((elements) =>
    elements.map((element) => {
      const {x, y, width, height} = element.getBoundingClientRect();
      return {x, y, width, height};
    })
  );
  // Keep rounded splitter borders out of the pane raster evidence.
  const visibleAreas = areas.map((area) => insetCaptureArea(area)).filter((area) => isOnScreen(area));
  if (visibleAreas.length !== 4) throw new Error('Expected four capture areas');
  const images = await captureAreas(surface, visibleAreas);
  return Promise.all(
    images.map(async (png, index) => {
      await writeFile(path.join(folder, `${label}-${index}.png`), png);
      return createHash('sha256').update(png).digest('hex');
    })
  );
}
