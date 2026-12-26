/** @file Compare OSC 4 changes against actual screen pixels, independently of cell state. */
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {liveContexts} from './contexts';
import {findComponent, findFiber} from '../e2e/terminal-restore-probe';
import {hide} from './surfaces';

const image = '\x1B[?25l\x1B[2J\x1B[H\x1B[48;5;42m \x1B[1m \x1B[0;7;38;5;42m \x1B[0m \x1B[48;2;16;32;48m \x1B[0m';
const reset = '\x1B]104;42\x07\x1B]110\x07\x1B]111\x07\x1B[0m\x1B[?25h';
const frames = ['\x1B]4;42;#cc2233\x07', '\x1B]4;42;#2255cc\x1B\\'];

async function paint(page: Page, data: string) {
  return page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    await new Promise<void>((resolve) => term.write(text, resolve));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const line = term.buffer.active.getLine(term.buffer.active.baseY);
    const cells = Array.from({length: 5}, (_, index) => {
      const cell = line?.getCell(index);
      if (!cell) throw new Error('Missing palette cell');
      return [cell.getChars(), cell.getBgColor(), cell.getFgColor(), cell.isBold(), cell.isInverse()];
    });
    return {cells};
  }, data);
}

async function sample(
  page: Page,
  app: ElectronApplication,
  destination: string,
  {id, data}: {id: string; data: string}
) {
  const {cells} = await paint(page, data);
  const picture = await page.locator('.term_active .xterm-screen').first().screenshot();
  await writeFile(path.join(destination, id + '.png'), picture);
  const pixels = await app.evaluate(
    ({nativeImage}, {encoded}) => {
      const picture = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
      const {width, height} = picture.getSize();
      const bitmap = picture.toBitmap();
      // The fixed true-colour control in column four locates the grid
      // even when Electron scales and clips the screenshot differently.
      const control = Buffer.from([48, 32, 16, 255]);
      const first = bitmap.indexOf(control);
      if (first === -1 || first % 4 !== 0) throw new Error('Missing true-colour control');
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
  return {cells, pixels};
}

type Frame = Awaited<ReturnType<typeof sample>>;
/** Example: a frame retaining the old palette fails even if every cell matches. */
export function verifyPalette(reference: Frame, frame: Frame, colour: number[]) {
  assert.deepEqual(frame.cells, reference.cells);
  assert.deepEqual(frame.pixels.slice(0, 3), [colour, colour, colour]);
  assert.deepEqual(frame.pixels.slice(3), reference.pixels.slice(3));
}

async function otherPane(page: Page, app: ElectronApplication, destination: string) {
  const original = await page.evaluateHandle(() => globalThis.__baudProbe.term);
  const newest = page.locator('.term_wrapper').last();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.term_wrapper').length === 3 &&
      document.querySelectorAll('.term_wrapper')[2]?.closest('.term_active') !== null
  );
  const fiber = await newest.evaluateHandle(findFiber);
  const component = await fiber.evaluateHandle(findComponent);
  try {
    await component.evaluate(({term}) => {
      if (term === globalThis.__baudProbe.term) throw new Error('Expected another pane');
      // SAFETY: the restore probe resolved the mounted terminal in this pane.
      globalThis.__baudProbe.term = term as typeof term & typeof globalThis.__baudProbe.term;
    });
    await page.locator('.term_active .xterm').click();
    await page.keyboard.insertText("printf 'READY-%s' PALETTE; read -r ignored");
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const buffer = globalThis.__baudProbe.term.buffer.active;
      return buffer
        .getLine(buffer.baseY + buffer.cursorY)
        ?.translateToString(true)
        .includes('READY-PALETTE');
    });
    return await sample(page, app, destination, {id: 'other', data: image});
  } finally {
    await original.evaluate((term) => {
      globalThis.__baudProbe.term = term;
    });
    await Promise.all([original.dispose(), component.dispose(), fiber.dispose()]);
  }
}

/** Example: runPalette(page, app, directory, 1) exercises both terminators. */
export async function runPalette(page: Page, app: ElectronApplication, destination: string, passes: number) {
  const capture = (id: string, text: string) => sample(page, app, destination, {id, data: text});
  const reference = await capture('reference', image);
  const results = [];
  const contexts = await liveContexts(page);
  try {
    for (let pass = 0; pass < passes; pass += 1) {
      const red = await capture('bel', frames[0]);
      const blue = await capture('st', frames[1]);
      results.push({red, blue});
      verifyPalette(reference, red, [204, 34, 51]);
      verifyPalette(reference, blue, [34, 85, 204]);
    }
    const restore = await hide(page, app, 'over-pool');
    const other = await otherPane(page, app, destination);
    assert.deepEqual(other, reference);
    await restore();
    const restored = await capture('restored', '\x1B[0m');
    verifyPalette(reference, restored, [34, 85, 204]);
    const final = await capture('reset', reset);
    assert.deepEqual(final, reference);
  } finally {
    await paint(page, reset);
    await writeFile(path.join(destination, 'palette.json'), JSON.stringify({contexts, reference, results}));
  }
}
