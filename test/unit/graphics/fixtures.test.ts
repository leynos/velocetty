/**
 * @file Pin Chafa, Termflix, TTE and TachyonFX bytes to their reviewed recordings.
 * Check the player with chafa-cells and incomplete demo reports with notcurses-summary.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {expect, test} from 'bun:test';
import type {Terminal as XtermTerminal} from 'xterm';
import {setupHappyDom} from '../../testUtils/happy-dom';
import {terminalCellDigest, terminalCells} from '../../replay/graphics/chafa-cells';
import {demoFrames} from '../../replay/graphics/notcurses-summary';
import {createHash} from 'node:crypto';

const base = path.resolve(import.meta.dir, '../../replay/graphics/fixtures');

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function write(terminal: XtermTerminal, bytes: Uint8Array) {
  await new Promise<void>((resolve) => terminal.write(bytes, resolve));
}

function onlcr(bytes: Uint8Array) {
  const output: number[] = [];
  for (const byte of bytes) {
    if (byte === 10) output.push(13);
    output.push(byte);
  }
  return Buffer.from(output);
}

async function runPlayer() {
  const executable = Bun.spawn(
    [process.execPath, path.join(import.meta.dir, '../../replay/graphics', 'play.ts'), 'chafa', '--period-ms=50'],
    {
      stdout: 'pipe',
      stderr: 'inherit'
    }
  );
  const [output, exitCode] = await Promise.all([new Response(executable.stdout).arrayBuffer(), executable.exited]);
  expect(exitCode).toBe(0);
  return Buffer.from(output);
}

async function runPlayerThroughLinuxPty() {
  const executable = Bun.spawn(['python3', path.join(import.meta.dir, '../../replay/graphics', 'play-in-pty.py')], {
    stdout: 'pipe',
    stderr: 'inherit',
    env: {
      ...process.env,
      BAUD_BUN: process.execPath,
      BAUD_PLAY: path.join(import.meta.dir, '../../replay/graphics', 'play.ts')
    }
  });
  const [output, exitCode] = await Promise.all([new Response(executable.stdout).arrayBuffer(), executable.exited]);
  expect(exitCode).toBe(0);
  return Buffer.from(output);
}

test('Chafa zoom images and all four glyph classes match their reviewed hashes', async () => {
  const root = path.join(base, 'chafa');
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  expect(manifest.geometry).toEqual({pixels: [120, 54], cells: [40, 18]});
  expect(manifest.frames).toHaveLength(4);
  for (const frame of manifest.frames) {
    const picture = await readFile(path.join(root, frame.image));
    expect(digest(picture)).toBe(frame.imageSha256);
    expect(frame.traces.map((trace: {symbol: string}) => trace.symbol)).toEqual([
      'quad',
      'sextant',
      'braille',
      'legacy'
    ]);
    for (const trace of frame.traces) {
      const bytes = await readFile(path.join(root, trace.path));
      expect(digest(bytes)).toBe(trace.sha256);
    }
  }
});

test('Termflix comparison traces retain the captured PTY bytes', async () => {
  const root = path.join(base, 'termflix');
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  expect(manifest.traces.map(({render, colour}: {render: string; colour: string}) => [render, colour])).toEqual([
    ['braille', 'ansi256'],
    ['braille', 'true-color'],
    ['half-block', 'ansi256'],
    ['half-block', 'true-color']
  ]);
  for (const trace of manifest.traces) {
    const compressed = await readFile(path.join(root, trace.path));
    const raw = gunzipSync(compressed);
    expect(digest(compressed)).toBe(trace.gzipSha256);
    expect(digest(raw)).toBe(trace.rawSha256);
    expect(raw.byteLength).toBe(trace.rawBytes);
  }
});

test('TTE sparse update recording retains its versioned format', async () => {
  const recording = await readFile(path.join(base, 'tte-highlight.tterec'));
  expect(recording.subarray(0, 7).toString()).toBe('TTEREC\x01');
  expect(digest(recording)).toBe('920b659bd12fd16cb7dba77fc59958443d4f3078a553f7db98acf8e1636c7b89');
  const input = await readFile(path.join(base, 'sparse-input.txt'), 'utf8');
  expect(input.trimEnd().endsWith('BAUD-SPARSE-FINAL')).toBe(true);
});

test('TachyonFX dashboard trace retains its timed key sequence and visible controls', async () => {
  const root = path.join(base, 'tachyonfx');
  const scheduleText = await readFile(path.join(root, 'schedule.json'), 'utf8');
  const schedule = JSON.parse(scheduleText);
  const compressed = await readFile(path.join(root, schedule.trace));
  const raw = gunzipSync(compressed);
  expect(digest(compressed)).toBe(schedule.gzipSha256);
  expect(digest(raw)).toBe(schedule.rawSha256);
  expect(raw.byteLength).toBe(schedule.rawBytes);
  expect(schedule.events.map((event: {key: string}) => event.key)).toEqual(['1', '2', '3', 'c', 'q']);
  expect(schedule.events.map((event: {elapsedMs: number}) => event.elapsedMs)).toEqual([515, 1008, 1508, 2008, 2508]);
  expect(schedule.exitCode).toBe(0);
  const output = raw.toString();
  for (const label of ['EffectRegistry Demo', 'Button 1', 'Button 2', 'Button 3']) {
    expect(output).toContain(label);
  }
});

test.serial('the executable Chafa sequence retains full cells, crops and its final sentinel', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('xterm');
    const root = path.join(base, 'chafa');
    const manifestText = await readFile(path.join(root, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestText);
    const output = onlcr(await runPlayer());
    const terminal = new Terminal({cols: 40, rows: 22, allowProposedApi: true});
    let offset = 0;
    for (const [index, frame] of manifest.frames.entries()) {
      for (const trace of frame.traces) {
        const label = `BAUD-CHAFA-${index}-${trace.symbol.toUpperCase()}`;
        const ending = Buffer.from(`${label}\x1B[K`);
        const boundary = output.indexOf(ending, offset);
        expect(boundary).toBeGreaterThanOrEqual(offset);
        const end = boundary + ending.byteLength;
        await write(terminal, output.subarray(offset, end));
        offset = end;
        const sentinel = terminal.buffer.active.getLine(19)?.translateToString(true);
        expect(sentinel).toBe(label);
        expect(terminalCellDigest(terminal)).toMatchSnapshot(`${index}-${trace.symbol}-full`);
        const crop = terminalCells(terminal)
          .slice(0, 16)
          .map((row) => row.slice(0, 36));
        const cropDigest = terminalCellDigest(terminal, 36, 16);
        const croppedBytes = Buffer.from(JSON.stringify(crop));
        expect(cropDigest).toBe(digest(croppedBytes));
        expect(cropDigest).toMatchSnapshot(`${index}-${trace.symbol}-crop`);
      }
    }
    const final = Buffer.from('BAUD-CHAFA-FINAL-16');
    expect(output.subarray(offset).includes(final)).toBe(true);
    await write(terminal, output.subarray(offset));
    expect(terminal.buffer.active.getLine(20)?.translateToString(true)).toBe('BAUD-CHAFA-FINAL-16');
    terminal.dispose();
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});

test.skipIf(process.platform !== 'linux' || process.env.RUN_CHAFA_PTY !== '1')(
  'Linux PTY output matches the OPOST and ONLCR model',
  async () => {
    const pipeOutput = onlcr(await runPlayer());
    const ptyOutput = await runPlayerThroughLinuxPty();
    const start = ptyOutput.indexOf(Buffer.from('\x1B[H\x1B[2J'));
    expect(start).toBeGreaterThanOrEqual(0);
    const flags = new Set(
      ptyOutput
        .subarray(0, start)
        .toString()
        .split(/[\s;]+/)
    );
    expect(flags.has('opost')).toBe(true);
    expect(flags.has('onlcr')).toBe(true);
    expect(ptyOutput.subarray(start)).toEqual(pipeOutput);
  }
);

test('Notcurses requires all four selected demos and a clean render summary', () => {
  const summary = [
    ' 1│  keller│  2s│    140│',
    ' 2│mojibake│  2s│    677│',
    ' 3│uniblock│  4s│    210│',
    ' 4│    grid│  8s│    768│',
    '0 failed renders, 0 failed rasters, 0 refreshes, 0 input errors'
  ];
  expect(demoFrames(summary).map(({frames}) => frames)).toEqual([140, 677, 210, 768]);
  expect(() => demoFrames(summary.slice(1))).toThrow('keller');
  expect(() => demoFrames([' 1│  keller│  0s│ 0│SKIPPED', ...summary.slice(1)])).toThrow('keller');
  expect(() => demoFrames([' 1│  keller│  0s│ 0│', ...summary.slice(1)])).toThrow('keller');
  expect(() => demoFrames([...summary.slice(0, 4), '10 failed renders, 0 failed rasters'])).toThrow('render');
});
