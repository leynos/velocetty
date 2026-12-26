/** @file Exercise the real 6.0 synchronized refresh timer and sample restored pictures. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {runProbe} from './launch';
import {checkBoundary, checkProgress} from './recovery-policy';
import {hide} from './surfaces';

const begin = '\x1B[?2026h';
const end = '\x1B[?2026l';
const clear = '\x1B[?25l\x1B[2J\x1B[H';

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

async function picture(page: Page, file: string) {
  await page.waitForTimeout(250);
  const image = await page.locator('.term_active .xterm-screen').first().screenshot({path: file});
  return createHash('sha256').update(image).digest('hex');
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
    const original = handler.bufferRows;
    handler.bufferRows = (first, last) => {
      globalThis.firstRefresh = Date.now();
      handler.bufferRows = original;
      original.call(handler, first, last);
    };
  });
}

async function boundary(page: Page) {
  const epoch = new Date('2026-01-01T00:00:00Z');
  await page.clock.install({time: epoch});
  await page.clock.pauseAt(new Date(epoch.getTime() + 5000));
  await observeFirstRefresh(page);
  const write = send(page, begin + clear + 'HELD');
  await page.clock.runFor(25);
  await write;
  const timing = await page.evaluate(() => {
    if (globalThis.firstRefresh === undefined) throw new Error('Missing refresh timer');
    return {origin: globalThis.firstRefresh, elapsed: Date.now() - globalThis.firstRefresh};
  });
  await page.clock.runFor(999 - timing.elapsed);
  const before = await mode(page);
  await page.clock.runFor(2);
  const after = await mode(page);
  const nextWrite = send(page, begin + clear + 'NEXT');
  await page.clock.runFor(50);
  await nextWrite;
  const next = await mode(page);
  const close = send(page, end);
  await page.clock.runFor(50);
  await close;
  const closed = await mode(page);
  await page.clock.resume();
  return {before, after, next, closed, origin: timing.origin};
}

await runProbe(async ({page, app, destination, actual}) => {
  const show = await hide(page, app, 'hidden');
  await show();
  await page.waitForTimeout(1500);
  const cycles = process.argv.includes('--stress') ? 10 : 1;
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    for (const hidden of [false, true]) {
      const prefix = path.join(destination, cycle + '-' + (hidden ? 'hidden' : 'shown'));
      await send(page, clear + 'BEFORE');
      const first = await picture(page, prefix + '-before.png');
      await send(page, begin + clear + 'RECOVER');
      const armed = await mode(page);
      const restore = hidden ? await hide(page, app, 'hidden') : undefined;
      await page.waitForTimeout(1800);
      await restore?.();
      await page.waitForTimeout(700);
      const recovered = await picture(page, prefix + '-after.png');
      const pending = await mode(page);
      await send(page, end + clear + 'RECOVER');
      const reference = await picture(page, prefix + '-reference.png');
      await writeFile(prefix + '.json', JSON.stringify({actual, armed, pending, first, recovered, reference}));
      if (!armed || pending) throw new Error('Timer failed');
      checkProgress(first, recovered, reference);
    }
  }
  const result = await boundary(page);
  await writeFile(path.join(destination, 'boundary.json'), JSON.stringify(result));
  checkBoundary(result);
});

// A second shell stays open so that a PTY exit cannot be confused with the
// application closing. The active Bash writes an unterminated frame and exits.
await runProbeExit();

async function runProbeExit() {
  await runProbe(
    async ({page, app, destination, actual}) => {
      const restore = await hide(page, app, 'hidden');
      await page.keyboard.press('Enter');
      await page.locator('nav ul li').nth(1).waitFor({state: 'detached', timeout: 15_000});
      await restore();
      await page.waitForTimeout(1500);
      await send(page, begin + clear + 'SURVIVOR' + end);
      const hash = await picture(page, path.join(destination, 'survivor.png'));
      const text = await page.evaluate(() =>
        globalThis.__baudProbe.term.buffer.active.getLine(0)?.translateToString(true)
      );
      if (text !== 'SURVIVOR' || (await mode(page))) throw new Error('Surviving pane failed');
      await writeFile(path.join(destination, 'exit.json'), JSON.stringify({hash, actual, text}));
    },
    String.raw`read -r; printf '\033[?2026hEXIT'; exit 0`,
    '-exit'
  );
}
