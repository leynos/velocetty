/**
 * @file Replay the TTE highlight and TachyonFX dashboard fixtures through xterm.
 * Verify visible text independently of the byte digests in fixtures.test.ts.
 */
import {expect, test} from 'bun:test';
import {gunzipSync, inflateSync} from 'node:zlib';
import {setupHappyDom} from '../../testUtils/happy-dom';

async function fixture(name: string) {
  return Buffer.from(await Bun.file(new URL(`../../replay/graphics/fixtures/${name}`, import.meta.url)).bytes());
}

async function highlightFrames() {
  const recording = await fixture('tte-highlight.tterec');
  const records = inflateSync(recording.subarray(7));
  const frames: string[] = [];
  // TTEREC v1 uses a one-byte tag and a little-endian payload size.
  for (let offset = 0; offset < records.length; ) {
    const tag = records.toString('ascii', offset, offset + 1);
    const size = records.readUInt32LE(offset + 1);
    offset += 5;
    if (tag === 'F') frames.push(`\x1B[H${records.toString('utf8', offset, offset + size).replaceAll('\n', '\r\n')}`);
    offset += size;
  }
  expect(frames).toHaveLength(129);
  return frames;
}

async function dashboard() {
  const raw = gunzipSync(await fixture('tachyonfx/dashboard.raw.gz'));
  // Inspect the alternate screen before the dashboard restores the shell.
  const restore = raw.lastIndexOf('\x1B[?1049l');
  expect(restore).toBeGreaterThan(0);
  return raw.subarray(0, restore);
}

async function screen(cols: number, rows: number, input: string | Uint8Array) {
  const {Terminal} = await import('xterm');
  const terminal = new Terminal({cols, rows, allowProposedApi: true});
  try {
    await new Promise<void>((resolve) => terminal.write(input, resolve));
    const buffer = terminal.buffer.active;
    return Array.from({length: rows}, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
  } finally {
    terminal.dispose();
  }
}

test('xterm renders the sparse sentinel and the dashboard controls', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const frames = await highlightFrames();
    const {Terminal} = await import('xterm');
    const terminal = new Terminal({cols: 40, rows: 12, allowProposedApi: true});
    try {
      for (const [start, end, colour] of [
        [0, 32, 'f200f1'],
        [32, 64, '8a008a']
      ] as const) {
        const update = frames.slice(start, end).join('');
        await new Promise<void>((resolve) => terminal.write(update, resolve));
        const buffer = terminal.buffer.active;
        const line = buffer.getLine(buffer.baseY + 11);
        expect(line?.translateToString(true).trim()).toBe('BAUD-SPARSE-FINAL');
        expect(line?.getCell(0)?.getFgColor()).toBe(Number.parseInt(colour, 16));
      }
    } finally {
      terminal.dispose();
    }
    const highlight = await screen(40, 12, frames.join(''));
    expect(highlight.at(-1)?.trim()).toBe('BAUD-SPARSE-FINAL');
    const dashboardRows = await screen(80, 24, await dashboard());
    const controls = dashboardRows.join('\n');
    for (const label of ['EffectRegistry Demo', 'Button 1', 'Button 2', 'Button 3']) expect(controls).toContain(label);
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});
