/** @file Compare OSC 4 changes against actual screen pixels, independently of cell state. */
import assert from 'node:assert/strict';
import {copyFile, writeFile} from 'node:fs/promises';
import path from 'node:path';

import type {ElectronApplication, Page} from 'playwright';
import {liveContexts} from './contexts';
import {activeTerminalHandle} from '../testUtils/terminal-observer';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {detectRenderer} from './filmstrip-queries';
import {digest} from './digest';
import type {Probe} from './launch';
import {hide} from './surfaces';

import {
  image,
  frames,
  reset,
  verifyPalette,
  verifyReference,
  observePaletteRestore,
  type RestoreSample,
  requireStableRestore,
  retainSample,
  standaloneReplay,
  paletteInput,
  sampleGrid,
  type Frame
} from './palette-policy';
type TerminalHandle = Awaited<ReturnType<typeof activeTerminalHandle>>;
type Session = Pick<Probe, 'page' | 'app' | 'destination'> & {term: TerminalHandle; now: () => number};

async function paint(handle: TerminalHandle, data: string) {
  return handle.evaluate(async (mounted, text) => {
    // SAFETY: activeTerminalHandle resolves the mounted xterm, including its write and cell APIs.
    const term = mounted as typeof globalThis.__baudProbe.term & typeof mounted;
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

async function captureAndSave({page, app, destination, term, now}: Session, id: string, data: string) {
  const {cells} = await paint(term, data);
  const picture = await page.locator('.term_active .xterm-screen').first().screenshot();
  const captureCompletedAtMs = now();
  await writeFile(path.join(destination, `${id}.png`), picture);
  const {width, height, bitmap} = await app.evaluate(({nativeImage}, encoded) => {
    const decoded = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
    return {...decoded.getSize(), bitmap: decoded.toBitmap().toString('base64')};
  }, picture.toString('base64'));
  const pixels = sampleGrid(Buffer.from(bitmap, 'base64'), width, height);
  return {id, cells, pixels, hash: digest(picture), captureCompletedAtMs};
}

async function saveCheckpoint(session: Session, id: string, data: string) {
  const reading = await captureAndSave(session, id, data);
  return retainSample(reading, (frame) =>
    writeFile(path.join(session.destination, `${frame.id}.json`), JSON.stringify(frame))
  );
}

async function otherPane(session: Session) {
  const term = await activeTerminalHandle(session.page);
  try {
    if (await term.evaluate((active, original) => active === original, session.term))
      throw new Error('Expected another pane');
    return await saveCheckpoint({...session, term}, 'other', image);
  } finally {
    await term.dispose();
  }
}

/** Example: runPalette(probe, clock) records both terminators on the measured renderer. */
export async function runPalette(probe: Probe, now: () => number) {
  const term = await activeTerminalHandle(probe.page);
  try {
    await replay(probe, {...probe, term, now});
  } finally {
    await term.dispose();
  }
}

async function checkSiblingAndRestore(
  session: Session,
  actual: Probe['actual'],
  checkpoints: Record<string, Frame>,
  reference: Frame
) {
  const {page, app} = session;
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  if (actual === 'webgl') {
    await waitForCondition(
      async () => (await detectRenderer(page)) === 'webgl',
      15_000,
      'New split did not take WebGL'
    );
  }
  const other = await otherPane(session);
  checkpoints.other = other;
  assert.deepEqual(other, reference);
  await restore();
  await waitForCondition(async () => (await detectRenderer(page)) === actual, 20_000, 'Renderer did not return');
}

async function replay({actual, rounds, build}: Probe, session: Session) {
  const {page, destination} = session;
  const passes = rounds === 1 ? 1 : rounds * 2;
  const input = paletteInput(passes);
  await writeFile(path.join(destination, 'palette.ansi'), input);
  await writeFile(path.join(destination, 'standalone.ansi'), standaloneReplay(passes));
  const capture = (id: string, text: string) => saveCheckpoint(session, id, text);
  let initial: Frame | undefined;
  const results = [];
  const contexts = await liveContexts(page);
  const sha256 = digest(Buffer.from(input));
  const checkpoints: Record<string, Frame> = {};
  const retained: RestoreSample[] = [];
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
    await checkSiblingAndRestore(session, actual, checkpoints, reference);
    const expected = results.at(-1)?.blue;
    assert.ok(expected, 'Missing ST palette checkpoint');
    restoration = await observePaletteRestore((id) => captureAndSave(session, id, ''), expected, {
      startedAtMs: session.now(),
      persist: async (sample) => {
        retained.push(sample);
        await writeFile(path.join(destination, `${sample.id}.json`), JSON.stringify(sample));
      }
    });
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
      await paint(session.term, reset);
    } finally {
      await writeFile(
        path.join(destination, 'palette.json'),
        JSON.stringify({
          build,
          actual,
          sha256,
          contexts,
          reference: initial,
          results,
          checkpoints,
          restoration: restoration ?? {interrupted: true, samples: retained}
        })
      );
    }
  }
}
