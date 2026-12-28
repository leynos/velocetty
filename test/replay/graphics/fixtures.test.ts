/** @file Guard the reviewed graphics workload bytes and their provenance manifests. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {expect, test} from 'bun:test';
import type {Terminal as XtermTerminal} from 'xterm';
import {setupHappyDom} from '../../testUtils/happy-dom';
import {demoFrames} from './notcurses-summary';

const base = path.resolve(import.meta.dir, 'fixtures');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function cellsDigest(terminal: XtermTerminal) {
  const rows = Array.from({length: terminal.rows}, (_, row) => {
    const line = terminal.buffer.active.getLine(row);
    return Array.from({length: terminal.cols}, (_, column) => {
      const cell = line?.getCell(column);
      return [cell?.getChars(), cell?.getWidth(), cell?.getFgColor(), cell?.getBgColor()];
    });
  });
  return digest(Buffer.from(JSON.stringify(rows)));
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
  expect(schedule.exitCode).toBe(0);
  const output = raw.toString();
  for (const label of ['EffectRegistry Demo', 'Button 1', 'Button 2', 'Button 3']) {
    expect(output).toContain(label);
  }
});

test('Chafa traces retain complete cells, cropped cells and final sentinels', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('xterm');
    const root = path.join(base, 'chafa');
    const manifestText = await readFile(path.join(root, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestText);
    for (const [index, frame] of manifest.frames.entries()) {
      for (const trace of frame.traces) {
        const bytes = await readFile(path.join(root, trace.path));
        const full = new Terminal({cols: 40, rows: 22, allowProposedApi: true});
        const crop = new Terminal({cols: 36, rows: 16, allowProposedApi: true});
        const data = `\x1B[H\x1B[2J${bytes.toString()}\x1B[20;1HBAUD-CHAFA-${index}-${trace.symbol.toUpperCase()}`;
        await Promise.all([
          new Promise<void>((resolve) => full.write(data, resolve)),
          new Promise<void>((resolve) => crop.write(data, resolve))
        ]);
        const sentinel = full.buffer.active.getLine(19)?.translateToString(true);
        expect(sentinel).toBe(`BAUD-CHAFA-${index}-${trace.symbol.toUpperCase()}`);
        expect(cellsDigest(full)).toMatchSnapshot(`${index}-${trace.symbol}-full`);
        expect(cellsDigest(crop)).toMatchSnapshot(`${index}-${trace.symbol}-crop`);
        full.dispose();
        crop.dispose();
      }
    }
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});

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
