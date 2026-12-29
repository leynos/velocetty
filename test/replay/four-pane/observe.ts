/** @file Pair a screenshot with each pane's independent xterm buffer and renderer. */
import type {Mounted} from './page-port';
import type {Locator, Page} from 'playwright';
import {renderExpectedGlyphCells} from './glyph-reference';
import {
  captureNativeAreas,
  nativeArea,
  captureAreas,
  captureGlyphPixels,
  type PaneFrame,
  type Surface
} from './captures';
import {insetCaptureArea} from './geometry';
import {failedSelections, scorePaneMarkers, selectPaneMarkers} from './pane-markers';
import type {GlyphState, SelectedGlyphEvidence, SelectedGlyphProbe} from './selected-glyph';
import type {GlyphProbeSelection} from './selected-glyph';

type Fiber = {stateNode?: Mounted; return?: Fiber};

export type PaneRegistration = Readonly<{index: number; host: Locator}>;

// Playwright serializes this callback, so it must close over no runtime imports.
function observe(host: Element) {
  const {view, term} = globalThis.fourPaneMount(host);
  const uid = view.props?.uid;
  if (!uid) throw new Error('Terminal UID missing');
  const generation = globalThis.fourPaneRegistry.generation(view);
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
function configureReadersInPage(operation: 'install' | 'dispose') {
  if (operation === 'dispose') {
    Reflect.deleteProperty(globalThis, 'fourPaneMount');
    Reflect.deleteProperty(globalThis, 'fourPaneRegistry');
    return;
  }
  function mountedTerminal(host: Element) {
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
  }
  globalThis.fourPaneMount = mountedTerminal;
  // The weak registry lives for one probe in this page and releases unmounted views.
  const generations = new WeakMap<Mounted, number>();
  let next = 0;
  globalThis.fourPaneRegistry = {
    generation: (view) => generations.get(view) ?? -1,
    register: (view) => {
      if (!generations.has(view)) generations.set(view, ++next);
    }
  };
}

function registerGeneration(host: Element) {
  globalThis.fourPaneRegistry.register(globalThis.fourPaneMount(host).view);
}

/** Example: await installPaneReaders(page) registers the four original mounts before any sampling. */
export async function installPaneReaders(page: Page) {
  await page.evaluate(configureReadersInPage, 'install' as const);
  for (const {host} of await registerPaneTerminals(page)) await host.evaluate(registerGeneration);
}

/** Example: release the generation registry after shell recovery and failure sampling. */
export async function disposePaneReaders(page: Page) {
  await page.evaluate(configureReadersInPage, 'dispose' as const);
}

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
  try {
    const {evidence} = await captureSelectedGlyphFrames(surface, states, requestedMarkers);
    return evidence;
  } catch (error) {
    if (!(error instanceof GlyphCaptureFailure)) throw error;
    return failedSelections(error.selections, error.message);
  }
}

/** An environmental capture failure retains frames and probe identity for the caller. */
export class GlyphCaptureFailure extends Error {
  constructor(
    message: string,
    readonly frames: readonly PaneFrame[],
    readonly selections: readonly GlyphProbeSelection[]
  ) {
    super(message);
  }
}

async function nativePaneGeometry(surface: Surface) {
  const [areas, zoom] = await Promise.all([
    visibleScreenAreas(surface.page),
    surface.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
  ]);
  if (areas.length !== 4) throw new Error('Expected four visible terminal raster frames');
  const native = areas.map((area) => nativeArea(area, zoom));
  return {areas, native};
}

function referenceRequests(
  probes: readonly SelectedGlyphProbe[],
  {areas, native}: Awaited<ReturnType<typeof nativePaneGeometry>>
) {
  return probes.map((probe) => {
    const area = native.at(probe.pane);
    const screen = areas.at(probe.pane);
    if (!area || !screen) throw new Error(`Missing native pane geometry for pane ${probe.pane}`);
    return {probe, width: area.width, height: area.height, screenHeight: screen.height};
  });
}

/** Capture one measured frame and score requested glyphs against stable Canvas references. */
export async function captureTimedGlyphFrames(surface: Surface, probes: readonly SelectedGlyphProbe[]) {
  if (probes.length === 0) return {frames: [], results: []};
  const {areas, native} = await nativePaneGeometry(surface);
  const requests = referenceRequests(probes, {native, areas});
  const before = await surface.page.evaluate(renderExpectedGlyphCells, requests);
  const pixels = await captureNativeAreas(surface.app, native);
  const frames = pixels.map((png, index) => ({png, screen: areas[index]}));
  try {
    const after = await surface.page.evaluate(renderExpectedGlyphCells, requests);
    const references = before.map((reference, index) => (reference.valid ? after[index] : reference));
    const {results} = await captureGlyphPixels(
      (callback, panes) => surface.app.evaluate(callback, panes),
      frames,
      probes,
      references
    );
    return {frames, results};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GlyphCaptureFailure(message, frames, []);
  }
}

/** Example: retain the very same PNGs passed to captureGlyphPixels for a failed restore. */
export async function captureSelectedGlyphFrames(
  surface: Surface,
  states: readonly GlyphState[],
  requestedMarkers?: readonly (string | undefined)[]
): Promise<{frames: PaneFrame[]; evidence: SelectedGlyphEvidence[]}> {
  let frames: PaneFrame[] = [];
  const {selections, probes} = selectPaneMarkers(states, requestedMarkers);
  if (probes.length === 0)
    return {frames, evidence: failedSelections(selections, 'No selected glyph capture was available')};

  try {
    const captured = await captureTimedGlyphFrames(surface, probes);
    frames = captured.frames;
    const {results} = captured;
    return {frames, evidence: scorePaneMarkers(selections, results)};
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new GlyphCaptureFailure(
      error.message,
      error instanceof GlyphCaptureFailure ? error.frames : frames,
      selections
    );
  }
}

/** Example: await capturePaneCrops(run) returns four PNGs for the evidence writer. */
export async function capturePaneCrops(surface: Surface) {
  const areas = await surface.page.locator('.term_wrapper:visible').evaluateAll((elements) =>
    elements.map((element) => {
      const {x, y, width, height} = element.getBoundingClientRect();
      return {x, y, width, height};
    })
  );
  // Keep rounded splitter borders out of the pane raster evidence.
  const visibleAreas = areas.map((area) => insetCaptureArea(area)).filter((area) => isOnScreen(area));
  if (visibleAreas.length !== 4) throw new Error('Expected four capture areas');
  return captureAreas(surface, visibleAreas);
}
