/** @file Exercise the real 6.0 synchronized refresh timer and sample restored pictures. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {runProbe, filmstripLaunch, parseProbeArguments, type Probe} from './launch';
import {requireRendererMatch} from './filmstrip';
import {detectRenderer} from './filmstrip-queries';
import {
  checkBoundary,
  checkFrames,
  boundaryExpectation,
  expectedLines,
  recoveryTrace,
  begin,
  end,
  clear,
  exitScript
} from './recovery-policy';
import {hide} from './surfaces';

async function send(page: Page, text: string) {
  await page.evaluate((data) => new Promise<void>((done) => globalThis.__baudProbe.term.write(data, done)), text);
}

async function mode(page: Page) {
  return page.evaluate(() => {
    // SAFETY: The cross-version harness is compiled against 5.3. This public mode arrived in 6.
    const modes = globalThis.__baudProbe.term.modes as {readonly synchronizedOutputMode?: boolean};
    if (modes.synchronizedOutputMode === undefined) throw new Error('Expected xterm 6');
    return modes.synchronizedOutputMode;
  });
}

async function picture({page, actual}: Probe, file: string) {
  await page.waitForTimeout(250);
  const image = await page.locator('.term_active .xterm-screen').first().screenshot({path: file});
  const text = await page.evaluate(
    () => globalThis.__baudProbe.term.buffer.active.getLine(0)?.translateToString(true) ?? null
  );
  const backend = await detectRenderer(page);
  requireRendererMatch(actual, backend);
  return {text, backend, hash: createHash('sha256').update(image).digest('hex')};
}

declare global {
  var firstRefresh: number | undefined;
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
    const original = handler.bufferRows;
    handler.bufferRows = (first, last) => {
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

async function boundary(page: Page) {
  const epoch = new Date('2026-01-01T00:00:00Z');
  await page.clock.install({time: epoch});
  await page.clock.pauseAt(new Date(epoch.getTime() + 5000));
  try {
    await observeFirstRefresh(page);
    await clockWrite(page, `${begin + clear}HELD`, 25);
    const timing = await refreshTiming(page);
    await page.clock.runFor(999 - timing.elapsed);
    const before = await mode(page);
    await page.clock.runFor(2);
    const after = await mode(page);
    // A cancelled deadline must not fire in a later, still-buffered frame.
    await observeFirstRefresh(page);
    await clockWrite(page, `${begin + clear}CANCEL`, 250);
    const cancelled = await refreshTiming(page);
    await clockWrite(page, end, 50);
    await clockWrite(page, `${begin + clear}NEXT`, 800);
    const next = await mode(page);
    await clockWrite(page, end, 50);
    const closed = await mode(page);
    return {before, after, next, closed, origin: timing.origin, cancelledOrigin: cancelled.origin};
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
  const result = await boundary(page);
  await writeFile(
    path.join(destination, 'boundary.json'),
    JSON.stringify({actual, build, expected: boundaryExpectation, result}, null, 2)
  );
  checkBoundary(result);
}

async function runExit(probe: Probe) {
  const {page, app, destination, actual, build} = probe;
  const restore = await hide(page, app, 'hidden');
  await page.keyboard.press('Enter');
  await page.locator('nav ul li').nth(1).waitFor({state: 'detached', timeout: 15_000});
  await restore();
  await page.waitForTimeout(1500);
  await send(page, `${begin + clear}SURVIVOR`);
  const armed = await mode(page);
  await send(page, end);
  const survivor = await picture(probe, path.join(destination, 'survivor.png'));
  const pending = await mode(page);
  await send(page, `${clear}SURVIVOR`);
  const reference = await picture(probe, path.join(destination, 'reference.png'));
  await writeFile(
    path.join(destination, 'exit.json'),
    JSON.stringify({actual, build, exitScript, expected: 'SURVIVOR', survivor, reference, armed, pending}, null, 2)
  );
  if (!armed || pending) throw new Error('Surviving pane failed to synchronize');
  if (survivor.text !== 'SURVIVOR' || survivor.hash !== reference.hash) throw new Error('Surviving pane failed');
}

const options = parseProbeArguments(process.argv.slice(2));
if (options.revision !== '6.0') throw new Error('Abandoned updates require xterm 6.0');
await runProbe(options, runRecovery, filmstripLaunch);
await runProbe({...options, destination: `${options.destination}-exit`}, runExit, {
  ...filmstripLaunch,
  seedProfile: (profile, renderer) => filmstripLaunch.seedProfile(profile, renderer, {shellCommand: exitScript})
});
