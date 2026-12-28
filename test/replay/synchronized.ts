/**
 * @file Orchestrate synchronized filmstrip captures in the real renderer.
 * captureRecord drives the terminal and returns buffers; persistence and report
 * adapters keep file writes, parser assertions and logging outside this loop.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import type {Page} from 'playwright';
import {pollForStableFinal} from './filmstrip-capture';
import {filmstripWrites, matchesFinal, expectedCheckpoints, requireRendererMatch, type JsonObject} from './filmstrip';
import {parseProbeArguments, runProbe, filmstripLaunch, type Probe} from './launch';
import {detectRenderer} from './filmstrip-queries';
import {saveEndpoint, persistFilmstripFrames, type CapturedFrame} from './filmstrip-persistence';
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
async function capture(
  page: Page,
  clock: Pick<Performance, 'now'>
): Promise<Omit<CapturedFrame, 'deadlineAtMs' | 'finalFrameObserved'>> {
  const captureStartedAtMs = clock.now();
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  const clip = await page.locator('.term_active .xterm-screen').first().boundingBox();
  if (!clip) throw new Error('Missing active terminal');
  const png = await page.screenshot({clip});
  const text = await page.evaluate(
    () => globalThis.__baudProbe.term.buffer.active.getLine(0)?.translateToString(true) ?? null
  );
  const captureCompletedAtMs = clock.now();
  return {
    captureStartedAtMs,
    captureCompletedAtMs,
    hash: createHash('sha256').update(png).digest('hex'),
    text,
    png
  };
}

type TerminalCapture = {
  write: (data: string | number[]) => Promise<void>;
  capture: () => ReturnType<typeof capture>;
  now: () => number;
};

// Draw B independently in one complete write, then verify that adding
// the final glyph changed the pixels at this exact renderer and size.
export async function endpointReference(terminal: TerminalCapture) {
  await terminal.write('\x1B[?25l\x1B[2J\x1B[HREADY é ');
  const withoutB = await terminal.capture();
  await terminal.write('\x1B[2J\x1B[HREADY é B');
  const first = await terminal.capture();
  const confirmation = await terminal.capture();
  if (first.text !== expectedCheckpoints[3] || !matchesFinal(confirmation, withoutB.hash, first.hash)) {
    throw new Error('Unstable or indistinguishable B reference');
  }
  return {hash: first.hash, first: first.png, withoutB: withoutB.png};
}

/** Example: captureRecord(terminal, true, endpointHash) returns four in-memory synchronized frames. */
export async function captureRecord(
  terminal: TerminalCapture,
  sync: boolean,
  expectedFinalHash: string
): Promise<RecordResult> {
  const writes = filmstripWrites(sync);
  await terminal.write(writes.initial);
  const firstCapture = await terminal.capture();
  const start = terminal.now();
  const deadlineAtMs = start + deadlineMs;
  const first: CapturedFrame = {...firstCapture, deadlineAtMs, finalFrameObserved: false};
  await terminal.write(writes.begin);
  await terminal.write(writes.clear);
  const clear: CapturedFrame = {
    ...(await terminal.capture()),
    deadlineAtMs,
    finalFrameObserved: false
  };
  await terminal.write(writes.prefix);
  await terminal.write(writes.leadingByte);
  const partial: CapturedFrame = {
    ...(await terminal.capture()),
    deadlineAtMs,
    finalFrameObserved: false
  };
  await terminal.write(writes.trailingByte);
  await terminal.write(writes.end);
  const observedFinal = await pollForStableFinal(
    () => terminal.capture(),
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

type Mode = 'initial' | 'resize' | 'restored';
type ScenarioPorts = {
  restoreTab: () => Promise<void>;
  resize: (columns: number) => Promise<void>;
  renderer: () => ReturnType<typeof detectRenderer>;
  terminal: TerminalCapture;
};

/** Example: the restored pair must use the same active renderer after a tab switch. */
export async function observePair(mode: Mode, actual: Probe['actual'], ports: ScenarioPorts) {
  if (mode === 'restored') await ports.restoreTab();
  await ports.resize(mode === 'initial' ? 18 : 12);
  requireRendererMatch(actual, await ports.renderer());
  const reference = await endpointReference(ports.terminal);
  const controlCapture = await captureRecord(ports.terminal, false, reference.hash);
  const syncCapture = await captureRecord(ports.terminal, true, reference.hash);
  return {reference, controlCapture, syncCapture};
}

type Pair = Awaited<ReturnType<typeof observePair>>;
async function savePair(
  {actual, revision, build}: Probe,
  {prefix, mode, epochMs}: {prefix: string; mode: Mode; epochMs: number},
  {reference, controlCapture, syncCapture}: Pair
) {
  await saveEndpoint(prefix, reference);
  const endpointHash = reference.hash;
  const control = await persistFilmstripFrames(`${prefix}-control`, controlCapture.frames);
  const synchronized = await persistFilmstripFrames(`${prefix}-sync`, syncCapture.frames);
  const report = {
    actual,
    revision,
    build,
    mode,
    endpointHash,
    expected: expectedCheckpoints,
    timebase: {clock: 'performance.now()', epochMs, deadlineMs},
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

function scenarioPorts({page, app}: Probe, clock: Pick<Performance, 'now'>): ScenarioPorts {
  return {
    async restoreTab() {
      const restore = await hide(page, app, 'hidden');
      await restore();
      await page.waitForTimeout(1000);
    },
    async resize(columns) {
      await page.evaluate((cols) => globalThis.__baudProbe.term.resize(cols, 4), columns);
      await page.waitForTimeout(750);
    },
    renderer: () => detectRenderer(page),
    terminal: {
      write: (data) => write(page, data),
      capture: () => capture(page, clock),
      now: () => clock.now()
    }
  };
}

/** Example: record an initial, resized and restored pair for each requested round. */
export async function runScenarios(probe: Probe, clock: Pick<Performance, 'now' | 'timeOrigin'>) {
  const ports = scenarioPorts(probe, clock);
  for (let cycle = 0; cycle < probe.rounds; cycle += 1) {
    for (const mode of ['initial', 'resize', 'restored'] as const) {
      const pair = await observePair(mode, probe.actual, ports);
      const prefix = path.join(probe.destination, `${cycle}-${mode}`);
      await savePair(probe, {prefix, mode, epochMs: clock.timeOrigin}, pair);
    }
  }
}

if (import.meta.main) {
  const options = parseProbeArguments(process.argv.slice(2));
  await runProbe(options, (probe) => runScenarios(probe, performance), filmstripLaunch);
}
