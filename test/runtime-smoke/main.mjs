/**
 * @file Capture xterm 6 DOM, WebGL and synchronized-output presentation.
 * The fixture reports buffer state; capturePage verifies that pixels changed.
 */
import {app, BrowserWindow} from 'electron';
import {fileURLToPath} from 'node:url';

const PIXEL_CHANNEL_THRESHOLD = 8;
const MIN_PRESENTED_PIXELS = 8;
const REDRAWS = ['B', 'C', 'D', 'E'];

function changedPixelCount(before, after) {
  const beforeSize = before.getSize();
  const afterSize = after.getSize();
  if (beforeSize.width !== afterSize.width || beforeSize.height !== afterSize.height) {
    throw new Error('Captured terminal bounds changed during a pixel comparison');
  }

  const beforeBitmap = before.toBitmap();
  const afterBitmap = after.toBitmap();
  let changedPixels = 0;
  for (let offset = 0; offset < beforeBitmap.length; offset += 4) {
    const channelDifference = Math.max(
      Math.abs((beforeBitmap[offset] ?? 0) - (afterBitmap[offset] ?? 0)),
      Math.abs((beforeBitmap[offset + 1] ?? 0) - (afterBitmap[offset + 1] ?? 0)),
      Math.abs((beforeBitmap[offset + 2] ?? 0) - (afterBitmap[offset + 2] ?? 0))
    );
    if (channelDifference > PIXEL_CHANNEL_THRESHOLD) changedPixels += 1;
  }
  return changedPixels;
}

async function captureTerminal(window) {
  const rect = await window.webContents.executeJavaScript('globalThis.probe.bounds()');
  return window.webContents.capturePage(rect);
}

async function callProbe(window, method, ...args) {
  const serializedArgs = JSON.stringify(args);
  return window.webContents.executeJavaScript(`globalThis.probe.${method}(...${serializedArgs})`);
}

function requirePresentation(label, changedPixels) {
  if (changedPixels < MIN_PRESENTED_PIXELS) {
    throw new Error(`${label} did not change enough captured pixels (${changedPixels})`);
  }
}

async function observeGlyphPresentation(window, glyph, label) {
  await callProbe(window, 'clear');
  const blankFirst = await captureTerminal(window);
  const blankStable = await captureTerminal(window);
  const negativeControlPixels = changedPixelCount(blankFirst, blankStable);
  if (negativeControlPixels !== 0) {
    throw new Error(`${label} blank negative control changed ${negativeControlPixels} pixels`);
  }

  await callProbe(window, 'writeGlyph', glyph);
  const rendered = await captureTerminal(window);
  const glyphPixels = changedPixelCount(blankStable, rendered);
  requirePresentation(`${label} glyph`, glyphPixels);
  return {blankNegativeControlPixels: negativeControlPixels, glyphChangedPixels: glyphPixels};
}

async function observeRedraw(window, initialFrame, glyph) {
  const buffer = await callProbe(window, 'redraw', glyph);
  if (buffer.trim() !== glyph) throw new Error(`Synchronized redraw buffer missed ${glyph}`);
  const frame = await captureTerminal(window);
  return changedPixelCount(initialFrame, frame);
}

async function observeIntermediateRedraws(window, initialFrame) {
  const changedPixels = [];
  for (const glyph of REDRAWS) changedPixels.push(await observeRedraw(window, initialFrame, glyph));
  if (changedPixels.every((count) => count === 0)) return changedPixels;
  throw new Error(`DEC mode 2026 exposed intermediate redraw pixels: ${changedPixels.join(', ')}`);
}

async function observeSplitClear(window, initialFrame) {
  const line = await callProbe(window, 'clear');
  if (line !== '') throw new Error('Split clear left text in the parser buffer');
  return changedPixelCount(initialFrame, await captureTerminal(window));
}

async function observeControl(window) {
  await callProbe(window, 'clear');
  const expectedBlank = await captureTerminal(window);
  await callProbe(window, 'writeGlyph', 'A');
  const initialFrame = await captureTerminal(window);
  const clearPixels = await observeSplitClear(window, initialFrame);
  requirePresentation('Unbracketed clear', clearPixels);
  const blank = await captureTerminal(window);
  if (changedPixelCount(expectedBlank, blank) !== 0) throw new Error('Unbracketed clear did not present a blank');
  await observeRedraw(window, initialFrame, REDRAWS.at(-1));
  requirePresentation('Unbracketed final glyph', changedPixelCount(blank, await captureTerminal(window)));
  return clearPixels;
}

async function observeAbandonedUpdate(window) {
  await callProbe(window, 'writeGlyph', 'R');
  const expected = await captureTerminal(window);
  const initial = await callProbe(window, 'beginSynchronizedRedraw');
  if (initial !== 'A') throw new Error('Abandoned update did not start at its known glyph');
  const initialFrame = await captureTerminal(window);
  requirePresentation('Recovery reference', changedPixelCount(initialFrame, expected));
  const heldPixels = await observeRedraw(window, initialFrame, 'R');
  if (heldPixels !== 0) throw new Error('Abandoned update leaked before recovery');
  const recovered = await callProbe(window, 'waitForRecovery');
  if (recovered !== 'R') throw new Error('Abandoned update lost its final buffer');
  const frame = await captureTerminal(window);
  const recoveredPixels = changedPixelCount(initialFrame, frame);
  requirePresentation('Abandoned update recovery', recoveredPixels);
  if (changedPixelCount(frame, expected) !== 0) throw new Error('Recovered image differs from the reference');
  return {heldPixels, recoveredPixels};
}

async function observeSynchronizedRedraws(window) {
  const initial = await callProbe(window, 'beginSynchronizedRedraw');
  if (initial.trim() !== 'A') throw new Error('Synchronized redraw did not start at its known glyph');
  const initialFrame = await captureTerminal(window);
  const clearPixels = await observeSplitClear(window, initialFrame);
  if (clearPixels !== 0) throw new Error('Synchronized clear became visible');
  const intermediateChangedPixels = await observeIntermediateRedraws(window, initialFrame);

  const finalBuffer = await callProbe(window, 'endSynchronizedRedraw');
  if (finalBuffer.trim() !== REDRAWS.at(-1)) throw new Error('Synchronized redraw did not retain its final glyph');
  const finalFrame = await captureTerminal(window);
  const finalChangedPixels = changedPixelCount(initialFrame, finalFrame);
  requirePresentation('DEC mode 2026 release', finalChangedPixels);
  await callProbe(window, 'writeGlyph', REDRAWS.at(-1));
  const expectedFrame = await captureTerminal(window);
  if (changedPixelCount(finalFrame, expectedFrame) !== 0)
    throw new Error('Released image differs from the final glyph');

  return {
    mode: 'DEC private mode 2026',
    redraws: REDRAWS.length,
    clearPixels,
    intermediateChangedPixels,
    finalChangedPixels,
    legacyXterm53: 'byte replay only; synchronized presentation semantics are unsupported'
  };
}

async function observePresentation(window, glyph, label) {
  const glyphPresentation = await observeGlyphPresentation(window, glyph, label);
  const controlClearPixels = await observeControl(window);
  const synchronizedOutput = await observeSynchronizedRedraws(window);
  const recovery = await observeAbandonedUpdate(window);
  return {...glyphPresentation, controlClearPixels, synchronizedOutput, recovery};
}

async function run() {
  const window = new BrowserWindow({
    width: 800,
    height: 400,
    webPreferences: {sandbox: true, contextIsolation: true}
  });
  try {
    await window.loadFile(fileURLToPath(new URL('fixture.html', import.meta.url)));
    const dom = await callProbe(window, 'open');
    if (dom.buffer !== 'DOM') throw new Error('DOM renderer did not retain its starting text');
    const domPresentation = await observePresentation(window, 'M', 'DOM renderer');

    const webgl = await callProbe(window, 'transitionToWebgl');
    if (webgl.buffer !== 'DOM WebGL') throw new Error('WebGL transition did not retain the fixture text');
    const webglPresentation = await observePresentation(window, 'W', 'WebGL renderer');

    console.log(
      JSON.stringify({
        electron: process.versions.electron,
        chromium: process.versions.chrome,
        dom: {cols: dom.cols, rows: dom.rows, ...domPresentation},
        webgl: {cols: webgl.cols, rows: webgl.rows, ...webglPresentation},
        // Preserve the original top-level WebGL result for existing readers.
        synchronizedOutput: webglPresentation.synchronizedOutput
      })
    );
  } finally {
    if (!window.webContents.isDestroyed()) {
      await window.webContents.executeJavaScript('globalThis.probe?.dispose()').catch(console.error);
    }
    window.destroy();
  }
}

// Let the main module finish loading before Electron dispatches its ready event.
app.once('ready', async () => {
  try {
    await run();
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
