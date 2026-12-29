/**
 * @file Exercise indexed palette restoration through the packaged Linux renderer.
 * The fast lane archives the report, intermediate samples and PNGs under baud-replay.
 */
import {expect, test} from 'bun:test';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {z} from 'zod';
import {digest} from '../replay/digest';
import {verifyPalette, verifyReference} from '../replay/palette-policy';

const replayTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;
const cell = z.array(z.union([z.string(), z.number(), z.boolean()]));
const pixel = z.array(z.number()).length(3);
const xterm = z.object({generation: z.literal('5.3')});
const frame = z.object({
  cells: z.array(cell).length(5),
  pixels: z.array(pixel).length(5)
});
const sample = z.object({id: z.string(), hash: z.string(), comparison: z.string(), captureCompletedAtMs: z.number()});
const reportSchema = z.object({
  actual: z.enum(['canvas', 'webgl']),
  build: z.object({packaged: z.literal(true), xterm}),
  reference: frame,
  results: z.array(z.object({red: frame, blue: frame})),
  checkpoints: z.object({restored: frame, other: frame, reset: frame}),
  restoration: z.object({
    stable: z.literal(true),
    stableFromMs: z.number().nonnegative().lt(1000),
    deadlineMs: z.literal(1000),
    samples: z.array(sample).min(2)
  })
});

async function verifyReport(directory: string, backend: 'canvas' | 'webgl', passes: number) {
  const raw = await readFile(path.join(directory, 'palette.json'), 'utf8');
  const {actual, reference, results, checkpoints, restoration} = reportSchema.parse(JSON.parse(raw));
  expect(actual).toBe(backend);
  verifyReference(reference);
  expect(results).toHaveLength(passes);
  for (const {red, blue} of results) {
    verifyPalette(reference, red, [204, 34, 51]);
    verifyPalette(reference, blue, [34, 85, 204]);
  }
  expect(checkpoints.other).toEqual(reference);
  expect(checkpoints.reset).toEqual(reference);
  expect(checkpoints.restored).toEqual(results[passes - 1].blue);
  const [first, last] = restoration.samples.slice(-2);
  expect([first.comparison, last.comparison]).toEqual(['current', 'current']);
  expect(first.captureCompletedAtMs).toBe(restoration.stableFromMs);
  expect(first.hash).toBe(last.hash);
  const restored = await readFile(path.join(directory, 'restored.png'));
  expect(digest(restored)).toBe(last.hash);
}

async function runPackaged(backend: 'canvas' | 'webgl', stress: boolean) {
  const root = path.resolve('dist/tmp/root/test/baud-replay/indexed-palette');
  await mkdir(root, {recursive: true});
  const parent = await mkdtemp(path.join(root, `${backend}-${stress ? 'stress' : 'short'}-`));
  const destination = path.join(parent, 'evidence');
  const binary = path.resolve(process.env.PALETTE_EXECUTABLE ?? 'dist/linux-unpacked/hyper');
  const command = [process.execPath, 'test/replay/run-palette.ts', destination, 'packaged', binary, backend, '5.3'];
  if (stress) command.push('--stress');
  await promisify(execFile)('python3', ['test/replay/bounded_xvfb.py', '175', ...command], {
    env: {...process.env, WAYLAND_DISPLAY: ''}
  });
  await verifyReport(destination, backend, stress ? 20 : 1);
}

for (const backend of ['canvas', 'webgl'] as const) {
  for (const stress of [false, true]) {
    replayTest(
      `indexed palette ${backend} ${stress ? 'stress' : 'short'} returns blue before reset`,
      () => runPackaged(backend, stress),
      185_000
    );
  }
}
