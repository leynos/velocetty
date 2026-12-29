/** @file Compare OSC 4 changes against actual screen pixels, independently of cell state. */
import assert from 'node:assert/strict';
import {copyFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pollForStableFinal} from './filmstrip-capture';
import type {ElectronApplication, Page} from 'playwright';
import {liveContexts} from './contexts';
import {activeTerminalHandle} from '../testUtils/terminal-observer';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {detectRenderer} from './filmstrip-queries';
import {digest} from './digest';
import type {Probe} from './launch';
import {hide} from './surfaces';

const image = '\x1B[?25l\x1B[2J\x1B[H\x1B[48;5;42m \x1B[1m \x1B[0;7;38;5;42m \x1B[0m \x1B[48;2;16;32;48m \x1B[0m';
const reset = '\x1B]104;42\x07\x1B]110\x07\x1B]111\x07\x1B[0m\x1B[?25h';
const frames = ['\x1B]4;42;#cc2233\x07', '\x1B]4;42;#2255cc\x1B\\'];

async function paint(page: Page, data: string) {
  return page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    if (text !== '') await new Promise<void>((resolve) => term.write(text, resolve));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const line = term.buffer.active.getLine(term.buffer.active.baseY);
    const cells = Array.from({length: 5}, (_, index) => {
      const cell = line?.getCell(index);
      if (!cell) throw new Error('Missing palette cell');
      return [
        cell.getChars(),
        cell.getBgColor(),
        cell.getFgColor(),
        Boolean(cell.isBold()),
        Boolean(cell.isInverse()),
        cell.isBgPalette(),
        cell.isFgPalette(),
        cell.isBgRGB()
      ];
    });
    return {cells};
  }, data);
}

async function readFrame(
  page: Page,
  app: ElectronApplication,
  destination: string,
  {id, data}: {id: string; data: string}
) {
  const {cells} = await paint(page, data);
  const picture = await page.locator('.term_active .xterm-screen').first().screenshot();
  const captureCompletedAtMs = performance.now();
  await writeFile(path.join(destination, `${id}.png`), picture);
  const pixels = await app.evaluate(
    ({nativeImage}, {encoded}) => {
      const picture = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
      const {width, height} = picture.getSize();
      const bitmap = picture.toBitmap();
      // The fixed true-colour control in column four locates the grid
      // even when Electron scales and clips the screenshot differently.
      const control = Buffer.from([48, 32, 16, 255]);
      const first = bitmap.indexOf(control);
      if (first === -1 || first % 4 !== 0) return null;
      let end = first;
      while (bitmap.subarray(end, end + 4).equals(control)) end += 4;
      const cellWidth = (end - first) / 4;
      const y = Math.min(height - 1, Math.floor(first / 4 / width) + 2);
      return Array.from({length: 5}, (_, i) => {
        const x = Math.floor(((first / 4) % width) + (i - 3.5) * cellWidth);
        const offset = 4 * (width * y + x);
        return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]];
      });
    },
    {encoded: picture.toString('base64')}
  );
  return {id, cells, pixels, hash: digest(picture), captureCompletedAtMs};
}

type Reading = Awaited<ReturnType<typeof readFrame>>;

function requireControl({cells, pixels}: Reading) {
  if (!pixels) throw new Error('Missing true-colour control');
  return {cells, pixels};
}

/** Example: retainSample saves the missing control and its image hash before rejecting the frame. */
export async function retainSample(reading: Reading, save: (reading: Reading) => Promise<void>) {
  await save(reading);
  return requireControl(reading);
}

async function sample(...args: Parameters<typeof readFrame>) {
  const reading = await readFrame(...args);
  return retainSample(reading, (frame) => writeFile(path.join(args[2], `${frame.id}.json`), JSON.stringify(frame)));
}

type Frame = Awaited<ReturnType<typeof sample>>;
const restoreDeadlineMs = 1000;

function compareRestore(expected: Frame, reading: Reading) {
  if (!isDeepStrictEqual(reading.cells, expected.cells)) return 'changed-cells';
  if (!reading.pixels) return 'missing-control';
  return isDeepStrictEqual(reading.pixels, expected.pixels) ? 'current' : 'changed-pixels';
}

/**
 * Observe the returning pane without sending more input. For example, a blank
 * frame followed by two identical blue frames is delayed and then stable.
 */
export async function observePaletteRestore(
  read: (id: string) => Promise<Reading>,
  expected: Frame,
  startedAtMs: number
) {
  const samples: (Reading & {comparison: ReturnType<typeof compareRestore>})[] = [];
  const capture = async () => {
    const reading = await read(samples.length === 0 ? 'restored-first' : `restored-${samples.length + 1}`);
    const sample = {
      ...reading,
      captureCompletedAtMs: reading.captureCompletedAtMs - startedAtMs,
      comparison: compareRestore(expected, reading)
    } as const;
    samples.push(sample);
    return sample;
  };
  const result = await pollForStableFinal(capture, (frame) => frame.comparison === 'current', restoreDeadlineMs);
  return {
    deadlineMs: restoreDeadlineMs,
    firstFrameCurrent: samples[0].comparison === 'current',
    delayed: result.finalFrameObserved && result.firstMatchingFrame !== samples[0],
    stable: result.finalFrameObserved,
    stableFromMs: result.finalFrameObserved ? result.firstMatchingFrame.captureCompletedAtMs : null,
    samples
  };
}

/** Example: a permanently blank or stale pane cannot reach the reset checkpoint. */
export function requireStableRestore(observation: Awaited<ReturnType<typeof observePaletteRestore>>) {
  const last = observation.samples.at(-1);
  assert.ok(last, 'Missing restored palette frame');
  const frame = requireControl(last);
  assert.ok(observation.stable, `Palette did not stabilize within ${observation.deadlineMs} ms (${last.comparison})`);
  return frame;
}

/** Example: a frame retaining the old palette fails even if every cell matches. */
export function verifyPalette(reference: Frame, frame: Frame, colour: number[]) {
  assert.deepEqual(frame.cells, reference.cells);
  assert.deepEqual(frame.pixels.slice(0, 3), [colour, colour, colour]);
  assert.deepEqual(frame.pixels.slice(3), reference.pixels.slice(3));
}

/** Example: reject an incorrectly indexed image even if its current colours match. */
export function verifyReference(frame: Frame) {
  const green = [0, 215, 135];
  assert.deepEqual(frame.pixels, [green, green, green, [0, 0, 0], [16, 32, 48]]);
  assert.deepEqual(frame.cells, [
    [' ', 42, -1, false, false, true, false, false],
    [' ', 42, -1, true, false, true, false, false],
    [' ', -1, 42, false, true, false, true, false],
    [' ', -1, -1, false, false, false, false, false],
    [' ', 1_056_816, -1, false, false, false, false, true]
  ]);
}

async function otherPane(page: Page, app: ElectronApplication, destination: string) {
  const original = await page.evaluateHandle(() => globalThis.__baudProbe.term);
  const component = await activeTerminalHandle(page);
  try {
    await component.evaluate((term) => {
      if (term === globalThis.__baudProbe.term) throw new Error('Expected another pane');
      // SAFETY: The shared observer resolved the mounted xterm in the new pane.
      globalThis.__baudProbe.term = term as typeof term & typeof globalThis.__baudProbe.term;
    });
    return await sample(page, app, destination, {id: 'other', data: image});
  } finally {
    await original.evaluate((term) => {
      globalThis.__baudProbe.term = term;
    });
    await Promise.all([original.dispose(), component.dispose()]);
  }
}

/** Example: paletteInput(1) pins the initial cells and one BEL and ST pair. */
export function paletteInput(passes: number) {
  return image + frames.join('').repeat(passes);
}

// Keep the animation digest independent of the cleanup performed by the driver.
/** Example: standaloneReplay(1) ends with default colours and a visible cursor. */
export function standaloneReplay(passes: number) {
  return paletteInput(passes) + reset;
}

/** Example: runPalette(probe) exercises both terminators on the measured renderer. */
export async function runPalette({page, app, destination, actual, rounds, build}: Probe) {
  const passes = rounds === 1 ? 1 : rounds * 2;
  const input = paletteInput(passes);
  await writeFile(path.join(destination, 'palette.ansi'), input);
  await writeFile(path.join(destination, 'standalone.ansi'), standaloneReplay(passes));
  const capture = (id: string, text: string) => sample(page, app, destination, {id, data: text});
  let initial: Frame | undefined;
  const results = [];
  const contexts = await liveContexts(page);
  const sha256 = digest(Buffer.from(input));
  const checkpoints: Record<string, Frame> = {};
  let restoration: Awaited<ReturnType<typeof observePaletteRestore>> | undefined;
  try {
    const reference = await capture('reference', image);
    initial = reference;
    verifyReference(reference);
    for (let pass = 0; pass < passes; pass += 1) {
      const red = await capture('bel', frames[0]);
      const blue = await capture('st', frames[1]);
      results.push({red, blue});
      verifyPalette(reference, red, [204, 34, 51]);
      verifyPalette(reference, blue, [34, 85, 204]);
    }
    assert.throws(() => verifyPalette(reference, reference, [204, 34, 51]));
    const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
    if (actual === 'webgl') {
      await waitForCondition(
        async () => (await detectRenderer(page)) === 'webgl',
        15_000,
        'New split did not take WebGL'
      );
    }
    const other = await otherPane(page, app, destination);
    checkpoints.other = other;
    assert.deepEqual(other, reference);
    await restore();
    await waitForCondition(async () => (await detectRenderer(page)) === actual, 20_000, 'Renderer did not return');
    const expected = results.at(-1)?.blue;
    assert.ok(expected, 'Missing ST palette checkpoint');
    restoration = await observePaletteRestore(
      (id) => readFrame(page, app, destination, {id, data: ''}),
      expected,
      performance.now()
    );
    const restored = requireStableRestore(restoration);
    const last = restoration.samples.at(-1);
    assert.ok(last);
    await copyFile(path.join(destination, `${last.id}.png`), path.join(destination, 'restored.png'));
    checkpoints.restored = restored;
    verifyPalette(reference, restored, [34, 85, 204]);
    const final = await capture('reset', reset);
    checkpoints.reset = final;
    assert.deepEqual(final, reference);
  } finally {
    try {
      await paint(page, reset);
    } finally {
      await writeFile(
        path.join(destination, 'palette.json'),
        JSON.stringify({build, actual, sha256, contexts, reference: initial, results, checkpoints, restoration})
      );
    }
  }
}
