/**
 * @file Orchestrate synchronized filmstrip captures in the real renderer.
 * captureRecord drives the terminal and returns buffers; persistence and report
 * adapters keep file writes, parser assertions and logging outside this loop.
 */
import {writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import type {Page} from 'playwright';
import {pollForStableFinal} from './filmstrip-capture';
import {filmstripWrites, matchesFinal, expectedCheckpoints, requireRendererMatch, type JsonObject} from './filmstrip';
import {parseProbeArguments, runProbe} from './launch';
import {detectRenderer} from './filmstrip-queries';
import {persistFilmstripFrames, type CapturedFrame} from './filmstrip-persistence';
import {finishFilmstripCycle} from './filmstrip-report';
import {hide} from './surfaces';

const deadlineMs = 1000;
type RecordResult = {
  frames: CapturedFrame[];
  finalObservation: {
    stableBeforeDeadline: boolean;
    firstMatchingCapture: {captureStartedAtMs: number; captureCompletedAtMs: number} | null;
    lastCapture: {captureStartedAtMs: number; captureCompletedAtMs: number};
  };
};

/** Example: write(page, [195]) submits one encoded UTF-8 byte through xterm. */
async function write(page: Page, data: string | number[]) {
  await page.evaluate(
    (bytes) =>
      new Promise<void>((done) => {
        const {term} = globalThis.__baudProbe;
        term.write(Array.isArray(bytes) ? new Uint8Array(bytes) : bytes, done);
      }),
    data
  );
}

/** Example: capture(page) returns a screenshot buffer and parser checkpoint without writing files. */
async function capture(page: Page): Promise<Omit<CapturedFrame, 'deadlineAtMs' | 'finalFrameObserved'>> {
  const captureStartedAtMs = performance.now();
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  const clip = await page.locator('.term_active .xterm-screen').first().boundingBox();
  if (!clip) throw new Error('Missing active terminal');
  const png = await page.screenshot({clip});
  const text = await page.evaluate(
    () => globalThis.__baudProbe.term.buffer.active.getLine(0)?.translateToString(true) ?? null
  );
  const captureCompletedAtMs = performance.now();
  return {
    captureStartedAtMs,
    captureCompletedAtMs,
    hash: createHash('sha256').update(png).digest('hex'),
    text,
    png
  };
}

// Draw B independently in one complete write, then verify that adding
// the final glyph changed the pixels at this exact renderer and size.
async function endpointReference(page: Page, prefix: string) {
  await write(page, '\x1B[?25l\x1B[2J\x1B[HREADY é ');
  const withoutB = await capture(page);
  await write(page, '\x1B[2J\x1B[HREADY é B');
  const first = await capture(page);
  const confirmation = await capture(page);
  await writeFile(`${prefix}-reference.png`, first.png);
  await writeFile(`${prefix}-without-b.png`, withoutB.png);
  if (first.text !== expectedCheckpoints[3] || !matchesFinal(confirmation, withoutB.hash, first.hash)) {
    throw new Error('Unstable or indistinguishable B reference');
  }
  return first.hash;
}

/** Example: captureRecord(page, true, endpointHash) returns four in-memory synchronized frames. */
async function captureRecord(page: Page, sync: boolean, expectedFinalHash: string): Promise<RecordResult> {
  const writes = filmstripWrites(sync);
  await write(page, writes.initial);
  const firstCapture = await capture(page);
  const start = performance.now();
  const deadlineAtMs = start + deadlineMs;
  const first: CapturedFrame = {...firstCapture, deadlineAtMs, finalFrameObserved: false};
  await write(page, writes.begin);
  await write(page, writes.clear);
  const clear: CapturedFrame = {
    ...(await capture(page)),
    deadlineAtMs,
    finalFrameObserved: false
  };
  await write(page, writes.prefix);
  await write(page, writes.leadingByte);
  const partial: CapturedFrame = {
    ...(await capture(page)),
    deadlineAtMs,
    finalFrameObserved: false
  };
  await write(page, writes.trailingByte);
  await write(page, writes.end);
  const observedFinal = await pollForStableFinal(
    () => capture(page),
    (frame) => matchesFinal(frame, first.hash, expectedFinalHash),
    deadlineAtMs
  );
  const final: CapturedFrame = {
    ...(observedFinal.finalFrameObserved ? observedFinal.firstMatchingFrame : observedFinal.frame),
    deadlineAtMs,
    finalFrameObserved: observedFinal.finalFrameObserved
  };
  const frames = [first, clear, partial, final];
  return {
    frames,
    finalObservation: {
      stableBeforeDeadline: observedFinal.finalFrameObserved,
      firstMatchingCapture: observedFinal.firstMatchingFrame
        ? {
            captureStartedAtMs: observedFinal.firstMatchingFrame.captureStartedAtMs,
            captureCompletedAtMs: observedFinal.firstMatchingFrame.captureCompletedAtMs
          }
        : null,
      lastCapture: {
        captureStartedAtMs: observedFinal.frame.captureStartedAtMs,
        captureCompletedAtMs: observedFinal.frame.captureCompletedAtMs
      }
    }
  };
}

const options = parseProbeArguments(process.argv.slice(2));
await runProbe(options, async ({page, app, destination, actual, revision, rounds, build}) => {
  for (let cycle = 0; cycle < rounds; cycle += 1) {
    for (const mode of ['initial', 'resize', 'restored'] as const) {
      if (mode === 'restored') {
        const restore = await hide(page, app, 'hidden');
        await restore();
        await page.waitForTimeout(1000);
      }
      await page.evaluate((cols) => globalThis.__baudProbe.term.resize(cols, 4), mode === 'initial' ? 18 : 12);
      await page.waitForTimeout(750);
      requireRendererMatch(actual, await detectRenderer(page));
      const prefix = path.join(destination, `${cycle}-${mode}`);
      const endpointHash = await endpointReference(page, prefix);
      const controlCapture = await captureRecord(page, false, endpointHash);
      const control = await persistFilmstripFrames(`${prefix}-control`, controlCapture.frames);
      const syncCapture = await captureRecord(page, true, endpointHash);
      const synchronized = await persistFilmstripFrames(`${prefix}-sync`, syncCapture.frames);
      const report = {
        actual,
        revision,
        build,
        mode,
        endpointHash,
        expected: expectedCheckpoints,
        timebase: {clock: 'performance.now()', epochMs: performance.timeOrigin, deadlineMs},
        control,
        controlFinalObservation: controlCapture.finalObservation,
        sync: synchronized,
        syncFinalObservation: syncCapture.finalObservation
      } satisfies JsonObject;
      await finishFilmstripCycle({
        reportFile: `${prefix}.json`,
        report,
        mode,
        control,
        synchronized,
        revision
      });
    }
  }
});
