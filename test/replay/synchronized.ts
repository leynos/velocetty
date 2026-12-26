/** @file Record a four-checkpoint filmstrip from the real application renderer. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {verifyPair} from './filmstrip';
import {runProbe} from './launch';
import {hide} from './surfaces';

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

async function capture(page: Page, file: string, start: number) {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  const clip = await page.locator('.term_active .xterm-screen').first().boundingBox();
  if (!clip) throw new Error('Missing active terminal');
  const png = await page.screenshot({clip});
  return {elapsed: performance.now() - start, hash: createHash('sha256').update(png).digest('hex'), png, file};
}

async function record(page: Page, prefix: string, sync: boolean) {
  await write(page, '\x1B[?25l\x1B[2J\x1B[HSTABLE A');
  const first = await capture(page, prefix + '-a.png', performance.now());
  const start = performance.now();
  await write(page, sync ? '\x1B[?2026h\x1B[' : '\x1B[');
  await write(page, '2J\x1B[H');
  const clear = await capture(page, prefix + '-clear.png', start);
  await write(page, 'READY ');
  await write(page, [195]);
  const partial = await capture(page, prefix + '-partial.png', start);
  await write(page, [169]);
  await write(page, sync ? ' B\x1B[?2026l' : ' B');
  const final = await capture(page, prefix + '-b.png', start);
  const text = await page.evaluate(() => globalThis.__baudProbe.term.buffer.active.getLine(0)?.translateToString(true));
  if (text !== 'READY é B') throw new Error('Unexpected parser checkpoint ' + text);
  const captures = [first, clear, partial, final];
  await Promise.all(captures.map(({file, png}) => writeFile(file, png)));
  return captures.map(({elapsed, hash}) => ({elapsed, hash}));
}

await runProbe(async ({page, app, destination, actual}) => {
  const revision = process.argv[6];
  if (!['5.3', '5.5', '6.0'].includes(revision)) throw new Error('Missing revision');
  const rounds = process.argv.includes('--stress') ? 10 : 1;
  for (let cycle = 0; cycle < rounds; cycle += 1) {
    for (const mode of ['initial', 'resize', 'restored']) {
      if (mode === 'restored') {
        const restore = await hide(page, app, 'hidden');
        await restore();
        await page.waitForTimeout(1000);
      }
      await page.evaluate((cols) => globalThis.__baudProbe.term.resize(cols, 4), mode === 'initial' ? 18 : 12);
      await page.waitForTimeout(750);
      const prefix = path.join(destination, cycle + '-' + mode);
      const control = await record(page, prefix + '-control', false);
      const sync = await record(page, prefix + '-sync', true);
      await writeFile(prefix + '.json', JSON.stringify({actual, revision, mode, control, sync}));
      console.log(mode, verifyPair(control, sync, revision === '6.0'));
    }
  }
});
