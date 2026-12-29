/** @file Exercise the four-pane Canvas glyph oracle against a mounted xterm. */
import {runInNewContext} from 'node:vm';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication} from 'playwright';
import {
  renderExpectedGlyphCells,
  type GlyphCaptureRequest,
  type GlyphReferenceResult
} from '../replay/four-pane/glyph-reference';
import {installPaneReaders} from '../replay/four-pane/observe';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const e2eTest = process.env.RUN_E2E === '1' && process.platform !== 'win32' ? test : test.skip;
const marker = 'PR';

function writeMarkerInPage(text: string) {
  const host = document.querySelector('.term_wrapper');
  if (!host) throw new Error('Terminal host is missing');
  const {term} = globalThis.fourPaneMount(host);
  term.options.fontFamily = 'monospace';
  term.options.fontSize = 24;
  return new Promise<void>((resolve) => term.write(`\u001B[2J\u001B[H${text}`, resolve));
}

function captureRequestInPage(markerText: string) {
  const host = document.querySelector('.term_wrapper');
  const screen = host?.querySelector('.xterm-screen');
  if (!host || !screen) throw new Error('Mounted terminal screen is missing');
  const {term} = globalThis.fourPaneMount(host);
  const {width, height} = screen.getBoundingClientRect();
  return {
    probe: {
      pane: 0,
      workload: 'recap' as const,
      uid: 'glyph-oracle-e2e',
      generation: 1,
      marker: markerText,
      row: 0,
      column: 0,
      columns: term.cols,
      rows: term.rows
    },
    width: Math.floor(width),
    height: Math.floor(height),
    screenHeight: height
  } satisfies GlyphCaptureRequest;
}

function expectedRasterSize(request: GlyphCaptureRequest, column: number) {
  return {
    width:
      Math.floor(((column + 1) * request.width) / request.probe.columns) -
      Math.floor((column * request.width) / request.probe.columns),
    height:
      Math.floor(((request.probe.row + 1) * request.height) / request.probe.rows) -
      Math.floor((request.probe.row * request.height) / request.probe.rows)
  };
}

function requireCellRaster(
  cell: Extract<GlyphReferenceResult, {valid: true}>['cells'][number],
  request: GlyphCaptureRequest,
  offset: number
) {
  const expected = expectedRasterSize(request, request.probe.column + offset);
  if (cell.glyph !== marker[offset]) throw new Error('Glyph oracle returned the wrong marker cell');
  if (cell.width !== expected.width) throw new Error('Glyph oracle returned the wrong cell width');
  if (cell.height !== expected.height) throw new Error('Glyph oracle returned the wrong cell height');
}

function requirePaintedPixels(cell: Extract<GlyphReferenceResult, {valid: true}>['cells'][number]) {
  const pixels = Buffer.from(cell.expected, 'base64');
  if (pixels.length !== cell.width * cell.height * 4) throw new Error('Glyph Canvas pixel dimensions are invalid');
  if (!pixels.some((channel, index) => index % 4 === 3 && channel > 0)) {
    throw new Error('Glyph Canvas reference contains no painted pixels');
  }
  return pixels;
}

function requireCompetingGlyphs(cell: Extract<GlyphReferenceResult, {valid: true}>['cells'][number], pixels: Buffer) {
  const expectedAlternatives = cell.glyph === 'P' ? ['R'] : ['P'];
  if (cell.alternatives.length !== expectedAlternatives.length) {
    throw new Error('Glyph oracle omitted a competing-glyph alternative');
  }
  for (const [index, alternative] of cell.alternatives.entries()) {
    if (Buffer.from(alternative, 'base64').equals(pixels)) {
      throw new Error(`Canvas reference for ${cell.glyph} matches its ${expectedAlternatives[index]} alternative`);
    }
  }
}

function requireValidReference(result: GlyphReferenceResult | undefined, request: GlyphCaptureRequest) {
  if (!result?.valid) throw new Error('Glyph oracle did not return a valid reference');
  if (result.cells.length !== marker.length) throw new Error('Glyph oracle returned the wrong cell count');
  for (const [offset, cell] of result.cells.entries()) {
    requireCellRaster(cell, request, offset);
    requireCompetingGlyphs(cell, requirePaintedPixels(cell));
  }
}

function mutateOracle(replacement: (source: string) => string) {
  const original = renderExpectedGlyphCells.toString();
  const mutated = replacement(original);
  if (mutated === original) throw new Error('Glyph oracle mutation did not change its source');
  // SAFETY: The source begins as the production callback, and replacements change only its return or cell-width expression.
  return runInNewContext(`(${mutated})`) as typeof renderExpectedGlyphCells;
}

e2eTest(
  'runs the Canvas glyph oracle against xterm and rejects constant and cell-size mutants',
  async () => {
    const isolated = await createIsolatedE2EEnvironment();
    let app: ElectronApplication | undefined;
    try {
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs, '--disable-gpu'],
        env: {...isolated.env, ELECTRON_DISABLE_SANDBOX: '1', RUN_E2E: '1'},
        timeout: 20_000
      });
      const page = await app.firstWindow({timeout: 10_000});
      await waitForRendererReady(page, 20_000);
      await installPaneReaders(page);
      await page.evaluate(writeMarkerInPage, marker);
      const request = await page.evaluate(captureRequestInPage, marker);
      const reference = await page.evaluate(renderExpectedGlyphCells, [request]);
      expect(() => requireValidReference(reference[0], request)).not.toThrow();

      const constantOracle = mutateOracle((source) =>
        source.replace(
          'return requests.map((request) => drawProbe(request));',
          "return requests.map(() => ({pane: 0, valid: false, reason: 'constant mutation'}));"
        )
      );
      const constantResult = await page.evaluate(constantOracle, [request]);
      expect(() => requireValidReference(constantResult[0], request)).toThrow(
        'Glyph oracle did not return a valid reference'
      );

      const cellSizeOracle = mutateOracle((source) =>
        source.replace('cellWidth = right - left,', 'cellWidth = right - left + 1,')
      );
      const cellSizeResult = await page.evaluate(cellSizeOracle, [request]);
      expect(() => requireValidReference(cellSizeResult[0], request)).toThrow(
        'Glyph oracle returned the wrong cell width'
      );

      await page.evaluate(writeMarkerInPage, 'QR');
      const changedMarker = await page.evaluate(renderExpectedGlyphCells, [request]);
      expect(changedMarker[0]).toEqual({
        pane: 0,
        valid: false,
        reason: 'Buffer marker changed before raster comparison'
      });

      await page.evaluate(writeMarkerInPage, marker);
      await page.evaluate(() => {
        const host = document.querySelector('.term_wrapper');
        if (!host) throw new Error('Terminal host is missing');
        globalThis.fourPaneMount(host).term.options.fontFamily = '';
      });
      const missingFont = await page.evaluate(renderExpectedGlyphCells, [request]);
      expect(missingFont[0]).toEqual({
        pane: 0,
        valid: false,
        reason: 'Terminal font details are unavailable'
      });
    } finally {
      if (app) await app.close();
      await isolated.cleanup();
    }
  },
  45_000
);
