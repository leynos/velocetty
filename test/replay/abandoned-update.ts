/**
 * @file Drive the abandoned-update probe through launch.ts and surfaces.ts.
 * Read the renderer through filmstrip-queries.ts and check it with filmstrip.ts.
 * The terminal-restore probe captures pictures. The recovery and exit policies
 * judge the trace, timer boundaries and survivor repaint independently.
 */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {runProbe, filmstripLaunch, parseProbeArguments, type Probe} from './launch';
import {requireRendererMatch} from './filmstrip';
import {detectRenderer} from './filmstrip-queries';
import {
  checkBoundary,
  checkTimedBoundary,
  matchesPtyState,
  checkFrames,
  boundaryExpectation,
  expectedLines,
  recoveryTrace,
  begin,
  end,
  clear,
  exitScript
} from './recovery-policy';
import {capture, installTerminalObserver, waitForCondition} from '../e2e/terminal-restore-probe';
import {hide} from './surfaces';
import {checkExitTiming, checkSurvivor} from './recovery-exit-policy';

async function send(page: Page, text: string) {
  await page.evaluate((data) => new Promise<void>((done) => globalThis.__baudProbe.term.write(data, done)), text);
}

async function paneState(page: Page) {
  const active = await capture.isActive(page);
  return page.evaluate((active) => {
    const capture = globalThis.__velocettyRestoreCapture;
    if (!capture) throw new Error('Missing observed terminal');
    const term = capture.terminal;
    // SAFETY: The shared observer predates this public xterm 6 mode.
    const {modes} = term as typeof term & {modes: {readonly synchronizedOutputMode?: boolean}};
    if (modes.synchronizedOutputMode === undefined) throw new Error('Expected xterm 6');
    return {
      armed: modes.synchronizedOutputMode,
      active,
      text: term.buffer.active.getLine(0)?.translateToString(true) ?? null
    };
  }, active);
}

async function mode(page: Page) {
  const {armed} = await paneState(page);
  return armed;
}

async function picture({page, actual}: Probe, file: string) {
  await page.waitForTimeout(250);
  const image = await page.locator('.term_active .xterm-screen').first().screenshot({path: file});
  const {text} = await paneState(page);
  const backend = await detectRenderer(page);
  requireRendererMatch(actual, backend);
  return {text, backend, hash: createHash('sha256').update(image).digest('hex')};
}

declare global {
  var firstRefresh: number | undefined;
  var bufferedAtMs: number | undefined;
}

async function observeFirstRefresh(page: Page) {
  await page.evaluate(() => {
    type Handler = {bufferRows: (first: number, last: number) => void};
    // SAFETY: The pinned 6.0 renderer exposes its synchronized output handler here.
    const view = globalThis.__baudProbe.term as typeof globalThis.__baudProbe.term & {
      _core: {_renderService: {_syncOutputHandler: Handler}};
    };
    const handler = view._core._renderService._syncOutputHandler;
    globalThis.firstRefresh = undefined;
    globalThis.bufferedAtMs = undefined;
    const original = handler.bufferRows;
    handler.bufferRows = (first, last) => {
      globalThis.bufferedAtMs = performance.now();
      globalThis.firstRefresh = Date.now();
      handler.bufferRows = original;
      original.call(handler, first, last);
    };
  });
}

async function clockWrite(page: Page, text: string, duration: number) {
  const write = send(page, text);
  await page.clock.runFor(duration);
  await write;
}

async function refreshTiming(page: Page) {
  return page.evaluate(() => {
    if (globalThis.firstRefresh === undefined) throw new Error('Missing refresh timer');
    return {origin: globalThis.firstRefresh, elapsed: Date.now() - globalThis.firstRefresh};
  });
}

type Visibility = 'shown' | 'hidden';

async function switchTab(page: Page, target: Visibility) {
  const hidden = target === 'hidden';
  await page.keyboard.press(hidden ? 'Control+2' : 'Control+1');
  await page.clock.runFor(100);
  await waitForCondition(async () => (await capture.isActive(page)) !== hidden, 5000, 'Clock tab switch failed');
}

async function cancelledDeadline(page: Page, visibility: Visibility) {
  const hidden = visibility === 'hidden';
  await observeFirstRefresh(page);
  await clockWrite(page, `${begin + clear}CANCEL`, 250);
  const cancelled = await refreshTiming(page);
  if (hidden) await switchTab(page, 'hidden');
  await clockWrite(page, end, 50);
  const cancelledState = await paneState(page);
  if (hidden) await switchTab(page, 'shown');
  await observeFirstRefresh(page);
  await clockWrite(page, `${begin + clear}NEXT`, 50);
  if (hidden) await switchTab(page, 'hidden');
  const timing = await refreshTiming(page);
  await page.clock.runFor(cancelled.origin + 1100 - timing.origin - timing.elapsed);
  const nextTiming = await refreshTiming(page);
  const next = await paneState(page);
  await clockWrite(page, end, 50);
  const closed = await mode(page);
  if (hidden) await switchTab(page, 'shown');
  return {
    cancelledOrigin: cancelled.origin,
    cancelledClosed: !cancelledState.armed,
    activeCancelled: cancelledState.active,
    cancelledElapsed: nextTiming.origin + nextTiming.elapsed - cancelled.origin,
    nextElapsed: nextTiming.elapsed,
    activeNext: next.active,
    next: next.armed,
    closed
  };
}

async function timedCycle(page: Page, visibility: Visibility) {
  const hidden = visibility === 'hidden';
  // A paused renderer may skip refreshes. Arm while shown, then hide before advancing to the deadline.
  await observeFirstRefresh(page);
  await clockWrite(page, `${begin + clear}HELD`, 25);
  if (hidden) await switchTab(page, 'hidden');
  const timing = await refreshTiming(page);
  await page.clock.runFor(999 - timing.elapsed);
  const before = await paneState(page);
  const {elapsed: beforeElapsed} = await refreshTiming(page);
  await page.clock.runFor(2);
  const after = await paneState(page);
  const {elapsed: afterElapsed} = await refreshTiming(page);
  if (hidden) await switchTab(page, 'shown');
  return {
    before: before.armed,
    after: after.armed,
    activeBefore: before.active,
    activeAfter: after.active,
    beforeElapsed,
    afterElapsed,
    origin: timing.origin,
    ...(await cancelledDeadline(page, visibility))
  };
}

async function boundary(page: Page) {
  const epoch = new Date('2026-01-01T00:00:00Z');
  await page.clock.install({time: epoch});
  await page.clock.pauseAt(new Date(epoch.getTime() + 5000));
  try {
    return {
      result: await timedCycle(page, 'shown'),
      hidden: await timedCycle(page, 'hidden'),
      restored: await timedCycle(page, 'shown')
    };
  } finally {
    await page.clock.resume();
  }
}

async function trial(probe: Probe, cycle: number, hidden: boolean, late: boolean) {
  const {page, app, destination, actual, build} = probe;
  const prefix = path.join(destination, `${cycle}-${hidden ? 'hidden' : 'shown'}-${late ? 'late' : 'abandoned'}`);
  const trace = recoveryTrace(late);
  await send(page, trace.before);
  const before = await picture(probe, `${prefix}-before.png`);
  await observeFirstRefresh(page);
  await send(page, trace.abandon);
  const armed = await mode(page);
  const restore = hidden ? await hide(page, app, 'hidden') : undefined;
  await page.waitForTimeout(1800);
  await restore?.();
  await page.waitForTimeout(700);
  const timing = await refreshTiming(page);
  const recovered = await picture(probe, `${prefix}-recovered.png`);
  const pending = await mode(page);
  if (late) await send(page, trace.release);
  await send(page, trace.reference);
  const reference = await picture(probe, `${prefix}-reference.png`);
  await send(page, trace.next);
  const synchronized = await mode(page);
  await send(page, trace.close);
  const closed = await mode(page);
  const next = await picture(probe, `${prefix}-next.png`);
  await send(page, trace.final);
  const final = await picture(probe, `${prefix}-final.png`);
  const frames = {before, recovered, reference, next, final};
  const modes = {before: armed, after: pending, next: synchronized, closed};
  const expected = {lines: expectedLines, modes: boundaryExpectation};
  await writeFile(`${prefix}.json`, JSON.stringify({build, actual, trace, timing, expected, modes, frames}, null, 2));
  checkBoundary(modes);
  checkFrames(frames);
}

async function runRecovery(probe: Probe) {
  const {page, app, destination, actual, build, rounds} = probe;
  const show = await hide(page, app, 'hidden');
  await show();
  await page.waitForTimeout(1500);
  for (let cycle = 0; cycle < rounds; cycle++) {
    for (const hidden of [false, true]) {
      await trial(probe, cycle, hidden, false);
      await trial(probe, cycle, hidden, true);
    }
  }
  const samples = await boundary(page);
  await writeFile(
    path.join(destination, 'boundary.json'),
    JSON.stringify({actual, build, expected: boundaryExpectation, ...samples}, null, 2)
  );
  checkTimedBoundary(samples.result, false);
  checkTimedBoundary(samples.hidden, true);
  checkTimedBoundary(samples.restored, false);
}

async function command(page: Page, input: string) {
  await page.keyboard.type(input);
  await page.keyboard.press('Enter');
}

const responses = {
  'arm-exit': {text: 'EXIT', armed: true},
  'arm-survivor': {text: 'SURVIVOR', armed: true},
  release: {text: 'SURVIVOR', armed: false},
  reset: {text: 'RESET', armed: false},
  reference: {text: 'SURVIVOR', armed: false}
} as const;

async function handshake(page: Page, input: keyof typeof responses) {
  const {text: expected, armed} = responses[input];
  await command(page, input);
  let state = await paneState(page);
  await waitForCondition(
    async () => {
      state = await paneState(page);
      return matchesPtyState(state, expected, armed);
    },
    5000,
    `Missing PTY response to ${input}`
  );
  return state;
}

async function exitTiming(page: Page) {
  return page.evaluate(() => {
    const originalDetached = !document.querySelector('[data-e2e-restore-terminal="original"]');
    const remainingPanes = document.querySelectorAll('.term_wrapper').length;
    const remainingTabs = document.querySelectorAll('nav ul li').length;
    const origin = globalThis.bufferedAtMs ?? null;
    const observedAt = performance.now();
    return {
      originalDetached,
      remainingPanes,
      remainingTabs,
      origin,
      observedAt,
      elapsed: origin === null ? null : observedAt - origin
    };
  });
}

async function exitBeforeTimeout({page, destination, actual, build}: Probe) {
  await observeFirstRefresh(page);
  let exiting;
  let timing;
  try {
    await page.locator('[data-e2e-restore-terminal="original"]').waitFor({state: 'attached', timeout: 5000});
    exiting = await handshake(page, 'arm-exit');
    await waitForCondition(
      () => page.evaluate(() => globalThis.bufferedAtMs !== undefined),
      1000,
      'Missing first buffered refresh'
    );
    await command(page, 'finish-exit');
    // Shell exit precedes removal of its terminal. Sample the same monotonic
    // renderer clock after removal to put an upper bound on the exit time.
    await page.locator('[data-e2e-restore-terminal="original"]').waitFor({state: 'detached', timeout: 15_000});
    await page.locator('nav ul li').nth(1).waitFor({state: 'detached', timeout: 15_000});
    await page.locator('.term_wrapper').nth(1).waitFor({state: 'detached', timeout: 15_000});
    timing = await exitTiming(page);
    checkExitTiming(timing);
    return {exiting, timing};
  } catch (error) {
    timing ??= await exitTiming(page).catch(() => null);
    await writeFile(
      path.join(destination, 'exit.json'),
      JSON.stringify(
        {
          actual,
          build,
          exitScript,
          exiting,
          timing,
          status: 'unproven_exit',
          error: String(error)
        },
        null,
        2
      )
    );
    throw error;
  }
}

async function runExit(probe: Probe) {
  const {page, app, destination, actual, build} = probe;
  const restore = await hide(page, app, 'hidden');
  await restore();
  await page.waitForTimeout(1500);
  const {exiting, timing} = await exitBeforeTimeout(probe);
  await page.waitForTimeout(1500);
  await installTerminalObserver(page);
  const survivorArmed = await handshake(page, 'arm-survivor');
  await handshake(page, 'release');
  const survivor = await picture(probe, path.join(destination, 'survivor.png'));
  const pending = await mode(page);
  await handshake(page, 'reset');
  const reset = await picture(probe, path.join(destination, 'reset.png'));
  await handshake(page, 'reference');
  const reference = await picture(probe, path.join(destination, 'reference.png'));
  await writeFile(
    path.join(destination, 'exit.json'),
    JSON.stringify(
      {
        actual,
        build,
        exitScript,
        expected: 'SURVIVOR',
        exiting,
        timing,
        survivorArmed,
        survivor,
        reset,
        reference,
        armed: survivorArmed.armed,
        pending
      },
      null,
      2
    )
  );
  if (pending) throw new Error('Surviving pane failed to synchronize');
  checkSurvivor({survivor, reset, reference});
}

const options = parseProbeArguments(process.argv.slice(2));
if (options.revision !== '6.0') throw new Error('Abandoned updates require xterm 6.0');
await runProbe(options, runRecovery, filmstripLaunch);
await runProbe({...options, destination: `${options.destination}-exit`}, runExit, {
  ...filmstripLaunch,
  seedProfile: (profile, renderer) => filmstripLaunch.seedProfile(profile, renderer, {shellCommand: exitScript})
});
