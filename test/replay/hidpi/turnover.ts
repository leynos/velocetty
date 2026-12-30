/** @file Revisit the same glyphs at two effective scales without rewriting the PTY fixture. */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import type {ElectronApplication, Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {snapshot} from '../probe';
import {waitForFit} from '../pty-fit';
import {defaultPtyTimeouts} from '../pty-options';
import {decodeInApp} from './codec';
import {inspectPane} from './display';
import {assertGrid, geometry, grid} from './grid';
import {changedPixels, digest} from './raster';
import {measureScale, proveTurnover} from './scale';

import type {Configuration} from './launch';

type Trial = {
  renderer: Configuration['renderer'];
  app: ElectronApplication;
  page: Page;
  capture: () => Promise<Buffer>;
  save: (name: string, data: Buffer | string) => Promise<void>;
};
type Atlas = {onChangeTextureAtlas?: (handler: () => void) => void};
declare global {
  var __scaleTrace: {dpr: number[]; atlasChanges: number; observable: boolean};
}

async function observe(page: Page) {
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: As in the atlas probe, locate the mounted add-on to subscribe to its public event only.
    const view = term as typeof term & {_addonManager?: {_addons: {instance: Atlas}[]}};
    const addon = view._addonManager?._addons.find(({instance}) => instance.onChangeTextureAtlas)?.instance;
    const trace = {dpr: [devicePixelRatio], atlasChanges: 0, observable: Boolean(addon)};
    globalThis.__scaleTrace = trace;
    addon?.onChangeTextureAtlas?.(() => {
      trace.atlasChanges++;
    });
    function watch() {
      const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      query.addEventListener(
        'change',
        () => {
          trace.dpr.push(devicePixelRatio);
          watch();
        },
        {once: true}
      );
    }
    watch();
    // Keep the selection separate from the glyph crop so each oracle can fail independently.
    term.select(0, 13, 9);
  });
}

async function semantics(page: Page) {
  const state = await snapshot(page);
  assertGrid(state.lines);
  assert.deepEqual(Buffer.from(state.writes.map(({data}) => data).join('')), grid);
  // Ignore extra blank rows and columns from fitting the newly available space.
  const cells = state.lines.slice(0, geometry.rows).map(({cells}) => cells.slice(0, geometry.columns));
  return {
    cursor: state.cursor,
    scrollback: state.scrollback,
    cells: digest(Buffer.from(JSON.stringify(cells)))
  };
}

async function zoomTo({app, page}: Trial, zoom: number) {
  const before = await page.evaluate(() => globalThis.__scaleTrace.dpr.length);
  await app.evaluate(
    ({BrowserWindow}, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),
    zoom
  );
  await waitForCondition(
    () => page.evaluate((count) => globalThis.__scaleTrace.dpr.length > count, before),
    5000,
    'No DPR event'
  );
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  const toast = page.getByTestId('notification-indicator').filter({hasText: /^\d+x\d+$/});
  await waitForCondition(
    () => toast.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity === '0')),
    8000,
    'Resize toast'
  );
}

async function crop({app, capture}: Trial, pane: Awaited<ReturnType<typeof inspectPane>>) {
  const {terminal, cssCell, dpr} = pane;
  const rect = {
    x: Math.round(terminal.x * dpr),
    y: Math.round(terminal.y * dpr),
    width: Math.floor(cssCell.width * 40 * dpr),
    height: Math.floor(cssCell.height * 8 * dpr)
  };
  const png = await capture();
  const encoded = await app.evaluate(
    ({nativeImage}, {rect, data}) => {
      const source = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      const image = source.crop(rect);
      return image.toPNG().toString('base64');
    },
    {rect, data: png.toString('base64')}
  );
  const bytes = Buffer.from(encoded, 'base64');
  const pixels = await decodeInApp(app, bytes);
  assert.equal(pixels.width, rect.width);
  assert.equal(pixels.height, rect.height);
  return {bytes, pixels};
}

// Keep a real low-resolution backing store at the new CSS extent and
// capture the compositor's output via the same path as the live terminal.
async function staleGlyphs(trial: Trial, source: Buffer, reference: Awaited<ReturnType<typeof sample>>) {
  const {terminal, dpr} = reference.pane;
  const {width, height} = reference.pixels;
  const canvas = await trial.page.evaluateHandle(
    async ({png, x, y, width, height}) => {
      const bytes = Uint8Array.from(atob(png), (char) => char.codePointAt(0) ?? 0);
      const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
      const surface = document.createElement('canvas');
      try {
        surface.width = bitmap.width;
        surface.height = bitmap.height;
        const context = surface.getContext('2d');
        if (!context) throw new Error('Missing stale control canvas');
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
      Object.assign(surface.style, {
        position: 'fixed',
        left: x + 'px',
        top: y + 'px',
        width: width + 'px',
        height: height + 'px',
        zIndex: '2147483647',
        pointerEvents: 'none'
      });
      document.body.append(surface);
      return surface;
    },
    {
      png: source.toString('base64'),
      x: Math.round(terminal.x * dpr) / dpr,
      y: Math.round(terminal.y * dpr) / dpr,
      width: width / dpr,
      height: height / dpr
    }
  );
  try {
    const size = await canvas.evaluate(async (element) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return {width: element.width, height: element.height};
    });
    assert.ok(size.width < width && size.height < height, 'The negative control must have a smaller backing store');
    const result = await crop(trial, reference.pane);
    return result.bytes;
  } finally {
    await canvas.evaluate((element) => element.remove());
    await canvas.dispose();
  }
}

/** Example: a WebGL run must reject DOM fallback even on the first zoom sample. */
export async function inspectCyclePane({page, renderer}: Pick<Trial, 'page' | 'renderer'>) {
  const pane = await inspectPane(page);
  if (pane.renderer !== renderer) throw new Error(`Expected ${renderer}, observed ${pane.renderer}`);
  return pane;
}

async function sample(trial: Trial, step: number) {
  const {app, page, save} = trial;
  const pane = await inspectCyclePane(trial);
  const state = await semantics(page);
  const telemetry = await page.evaluate(() => {
    const {term, frames} = globalThis.__baudProbe;
    return {
      ...globalThis.__scaleTrace,
      selection: term.getSelection(),
      range: term.getSelectionPosition(),
      frames: frames.length,
      longestFrameMs: Math.max(0, ...frames)
    };
  });
  const runtime = await app.evaluate(({BrowserWindow, app}) => ({
    zoom: BrowserWindow.getAllWindows()[0].webContents.getZoomFactor(),
    memoryKiB: app.getAppMetrics().map(({type, memory}) => [type, memory.workingSetSize])
  }));
  const first = await crop(trial, pane);
  const second = await crop(trial, pane);
  await save(`scale-${step}.png`, first.bytes);
  const tolerance = changedPixels(first.pixels, second.pixels);
  const record = {pane, state, telemetry, runtime, tolerance, hash: digest(first.bytes)};
  await save(`scale-${step}.json`, JSON.stringify(record, null, 2));
  return {...record, ...first, measured: measureScale(pane, pane.grid)};
}

/** Example: exerciseScale(trial) zooms the same disposable pane, never changing its font settings. */
export async function exerciseScale(trial: Trial) {
  // Leave spare columns for different scrollbar widths and font rounding.
  // Reflow across the last glyph belongs to the separate resize fixture.
  await trial.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(900, 450));
  await waitForFit(trial.page, defaultPtyTimeouts.fitDebounceMs);
  await observe(trial.page);
  const initial = await sample(trial, 0);
  assert.equal(initial.telemetry.selection, 'HIDPI-END');
  const normal = initial.runtime.zoom;
  const results = [];
  for (const [step, zoom] of [normal / 1.2, normal, normal / 1.2, normal].entries()) {
    await zoomTo(trial, zoom);
    const current = await sample(trial, step + 1);
    assert.deepEqual(current.pane.font, initial.pane.font);
    assert.deepEqual(current.state, initial.state);
    assert.ok(Math.abs(current.runtime.zoom - zoom) < 0.001, 'Incorrect zoom');
    assert.ok(Math.abs(current.pane.dpr - (initial.pane.dpr * zoom) / normal) < 0.001, 'Stale DPR');
    results.push(current);
  }
  const [smaller, reference, smallerRepeat, repeat] = results;
  assert.ok(changedPixels(initial.pixels, reference.pixels) <= initial.tolerance, 'Changed original glyph crop');
  assert.ok(changedPixels(smaller.pixels, smallerRepeat.pixels) <= smaller.tolerance, 'Changed smaller glyph crop');
  const stale = await staleGlyphs(trial, smaller.bytes, reference);
  await trial.save('scale-stale.png', stale);
  const control = proveTurnover(
    reference.pixels,
    repeat.pixels,
    await decodeInApp(trial.app, stale),
    reference.tolerance
  );
  const selectionPreserved = results.every(
    ({telemetry}) =>
      telemetry.selection === initial.telemetry.selection && isDeepStrictEqual(telemetry.range, initial.telemetry.range)
  );
  return {
    control,
    renderer: initial.pane.renderer,
    selectionPreserved,
    steps: [initial, ...results].map(({measured, hash, telemetry}) => ({measured, hash, telemetry}))
  };
}

type SelectionStep = {telemetry: {selection: string; range?: unknown}};

/** For example, a changed selection in step three leaves failure evidence before rejecting the trial. */
export async function persistScaleCycle(
  cycle: {steps: readonly SelectionStep[]; control: unknown},
  save: Trial['save']
) {
  const initial = cycle.steps[0].telemetry;
  const selectionPreserved = cycle.steps.every(
    ({telemetry}) => telemetry.selection === initial.selection && isDeepStrictEqual(telemetry.range, initial.range)
  );
  await save('scale-cycle.json', JSON.stringify({...cycle, selectionPreserved}, null, 2));
  if (!selectionPreserved) throw new Error('The selected sentinel changed during the scale cycle');
}
