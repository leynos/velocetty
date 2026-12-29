/**
 * @file Compare four Termflix plasma streams using the shared manifest.
 * Use termflix-frames to exclude torn updates and chafa-cells to snapshot xterm.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {expect, test} from 'bun:test';
import type {Terminal} from 'xterm';
import {setupHappyDom} from '../../testUtils/happy-dom';
import manifest from '../../replay/graphics/fixtures/termflix/manifest.json';
import {terminalCellDigest} from '../../replay/graphics/chafa-cells';
import {completeFrames} from '../../replay/graphics/termflix-frames';

const start = '\x1B[?2026h';
const end = '\x1B[?2026l';
const reset = '\x1B[0m';
const preamble = '\x1B[?1049h\x1B[?25l';

test('a cleanup marker cannot complete a truncated colour sequence', () => {
  const complete = (start + reset + end).repeat(18);
  const partial = `${start}\x1B[38;5;${end}`;
  expect(() => completeFrames(Buffer.from(preamble + complete + partial))).toThrow('Incomplete Termflix frame 19');
  expect(() => completeFrames(Buffer.from(preamble + complete + start + reset))).toThrow(
    'Incomplete Termflix frame 19'
  );
});

async function comparePlasma(terminal: Terminal, trace: (typeof manifest.traces)[number]) {
  const file = path.join(import.meta.dir, '../../replay/graphics', 'fixtures', 'termflix', trace.path);
  const frames = completeFrames(gunzipSync(await readFile(file)));
  for (const [index, frame] of frames.entries()) {
    await new Promise<void>((resolve) => terminal.write(frame, resolve));
    if (![1, 10, 19].includes(index + 1)) continue;
    const cell = terminal.buffer.active.getLine(0)?.getCell(0);
    expect(cell?.getChars()).toMatch(trace.render === 'braille' ? /[⠀-⣿]/u : /▀/u);
    expect(Boolean(cell?.isFgRGB())).toBe(trace.colour === 'true-color');
    expect(Boolean(cell?.isFgPalette())).toBe(trace.colour === 'ansi256');
    expect(terminalCellDigest(terminal)).toMatchSnapshot(`${trace.render} ${trace.colour} frame ${index + 1}`);
  }
}

test.serial('plasma modes retain their glyphs, colours and intermediate screens', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('xterm');
    for (const trace of manifest.traces) {
      const terminal = new Terminal({cols: 40, rows: 20, allowProposedApi: true});
      try {
        await comparePlasma(terminal, trace);
      } finally {
        terminal.dispose();
      }
    }
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});
