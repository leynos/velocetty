/**
 * @file Verify the read-only screenshot seam for observeSixelOutput.
 * A changed canvas, an incorrect palette or a single painted block cannot
 * stand in for the expected sixel image. No renderer or PTY is needed here.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {verifySixelOutput} from '../e2e/sixel-probe';
import {hasSixelTile, sixelTile} from '../e2e/sixel-tile';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const width = 128;
const red = [0, 0, 255, 255];
const green = [0, 255, 0, 255];
const blue = [255, 0, 0, 255];
const yellow = [0, 255, 255, 255];

function snapshot(left: number[], right: number[]) {
  const bytes = new Uint8Array(width * 96 * 4);
  for (let y = 0; y < 30; y++) {
    for (let x = 0; x < 64; x++) bytes.set(x < 32 ? left : right, 4 * (y * width + x));
  }
  return bytes;
}

test('hasSixelTile reads both painted regions without changing the captured bitmap', () => {
  const image = snapshot(red, green);
  const before = new Uint8Array(image);
  expect(hasSixelTile(image, width, 'renderer')).toBe(true);
  expect(hasSixelTile(image, width, 'pty')).toBe(false);
  expect(image).toEqual(before);
  expect(hasSixelTile(snapshot(blue, yellow), width, 'pty')).toBe(true);
});

test('an empty, reversed, incomplete or stale screenshot is insufficient', () => {
  for (const failed of [new Uint8Array(), snapshot(green, red), snapshot(red, red), snapshot(blue, yellow)]) {
    expect(hasSixelTile(failed, width, 'renderer')).toBe(false);
  }
  const damaged = snapshot(red, green);
  damaged.fill(0, 11 * width * 4, 19 * width * 4);
  expect(hasSixelTile(damaged, width, 'renderer')).toBe(false);
});

test('both requests paint five six-pixel bands with distinct colours', () => {
  const bands = Array.from({length: 5}, () => '#1!32~#2!32~').join('-');
  expect(sixelTile('renderer')).toBe(`\x1B[2J\x1B[H\x1BPq#1;2;100;0;0#2;2;0;100;0${bands}\x1B\\`);
  expect(sixelTile('pty')).toBe(`\x1B[2J\x1B[H\x1BPq#1;2;0;0;100#2;2;100;100;0${bands}\x1B\\`);
});

test('scaled and offset tiles tolerate an interpolated boundary and an overlapping cursor', () => {
  const bytes = new Uint8Array(width * 96 * 4);
  for (let y = 10; y < 46; y++) {
    for (let x = 12; x < 80; x++) {
      // Cover the first candidate interior so the matcher must find intact rows below it.
      const cursor = x === 34 && y < 24;
      if (x !== 42 && !cursor) bytes.set(x < 42 ? red : green, 4 * (y * width + x));
    }
  }
  expect(hasSixelTile(bytes, width, 'renderer')).toBe(true);
});

test('a successfully painted retry cannot conceal an earlier renderer exception', async () => {
  const errors: Error[] = [];
  const page = {pageErrors: async () => errors};
  let painted = false;
  const probe = verifySixelOutput(page, async () => {
    errors.push(new WebAssembly.CompileError('WebAssembly.instantiate() blocked by script-src'));
    painted = hasSixelTile(snapshot(red, green), width, 'renderer');
  });
  await expect(probe).rejects.toThrow('WebAssembly.instantiate() blocked by script-src');
  expect(painted).toBe(true);
});

test('a clean page accepts painted output and preserves a missing-image failure', async () => {
  const page = {pageErrors: async () => []};
  await verifySixelOutput(page, async () => {
    expect(hasSixelTile(snapshot(blue, yellow), width, 'pty')).toBe(true);
  });
  await expect(
    verifySixelOutput(page, async () => {
      throw new Error('Missing renderer tile');
    })
  ).rejects.toThrow('Missing renderer tile');
});

const pageError = fc.string({maxLength: 40}).map((message) => new Error(message));
const pageErrors = fc.array(pageError, {maxLength: 4});
const paintFailure = fc.option(pageError, {nil: undefined});

test('property: thrown paint errors win; successful paint reports the earliest page error', async () => {
  await fc.assert(
    fc.asyncProperty(pageErrors, pageErrors, paintFailure, async (beforePaint, afterPaint, paintError) => {
      const errors = [...beforePaint];
      let paintCalls = 0;
      let pageErrorReads = 0;
      const page = {
        pageErrors: async () => {
          pageErrorReads++;
          return errors;
        }
      };
      const paint = async () => {
        paintCalls++;
        errors.push(...afterPaint);
        if (paintError) throw paintError;
      };

      const verification = verifySixelOutput(page, paint);

      if (paintError) {
        await expect(verification).rejects.toBe(paintError);
        expect(paintCalls).toBe(1);
        expect(pageErrorReads).toBe(0);
        return;
      }

      const firstPageError = beforePaint.at(0) ?? afterPaint.at(0);
      await (firstPageError
        ? expect(verification).rejects.toBe(firstPageError)
        : expect(verification).resolves.toBeUndefined());
      expect(paintCalls).toBe(1);
      expect(pageErrorReads).toBe(1);
    }),
    {numRuns: fastCheckRunCount(), seed: 43_506}
  );
});
