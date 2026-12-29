/**
 * @file Exercise play.ts as a subprocess, including its preflight and deadlines.
 * The corruption test copies the player and fixtures to keep reviewed bytes intact.
 */
import {expect, test} from 'bun:test';
import {appendFile, copyFile, cp, mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import manifest from '../../replay/graphics/fixtures/chafa/manifest.json';

const graphics = path.resolve(import.meta.dir, '../../replay/graphics');
const fixtureDir = 'fixtures/chafa';

async function play(seconds: number, directory = graphics, preload: string[] = []) {
  const args = [
    process.execPath,
    ...preload,
    path.join(directory, 'play.ts'),
    'chafa',
    '--period-ms=50',
    `--duration=${seconds}`
  ];
  const child = Bun.spawn(args, {stdout: 'pipe', stderr: 'pipe', timeout: 4000});
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text()
  ]);
  return {status, stdout, stderr};
}

test('the player verifies even the final trace before emitting the first frame', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'chafa-player-'));
  try {
    // Resolve the same locked dependencies without installing packages in the copy.
    await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(root, 'node_modules'), 'junction');
    for (const file of ['play.ts', 'chafa-options.ts'])
      await copyFile(path.join(graphics, file), path.join(root, file));
    await cp(path.join(graphics, fixtureDir), path.join(root, fixtureDir), {recursive: true});
    const last = manifest.frames.at(-1)?.traces.at(-1);
    if (!last) throw new Error('Expected a final Chafa trace');
    await appendFile(path.join(root, fixtureDir, last.path), 'tampered');
    const {status, stdout, stderr} = await play(0.001, root);
    expect(status).not.toBe(0);
    expect(stderr).toContain(`Trace digest mismatch: ${last.path}`);
    expect(stdout).toBe('');
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

function expectSequence(output: Awaited<ReturnType<typeof play>>, count: number) {
  expect(output.status).toBe(0);
  const labels = manifest.frames.flatMap((frame, index) =>
    frame.traces.map(({symbol}) => `BAUD-CHAFA-${index}-${symbol.toUpperCase()}`)
  );
  const expected = Array.from({length: count}, (_, index) => labels[index % labels.length]);
  const played = output.stdout.match(/BAUD-CHAFA-\d+-[A-Z]+/g) ?? [];
  expect([...played]).toEqual(expected);
  expect(output.stdout.trimEnd().endsWith(`BAUD-CHAFA-FINAL-${count}\x1B[K`)).toBe(true);
}

test('a duration shorter than one period stops after the first frame', async () => {
  expectSequence(await play(0.001), 1);
});

test('zero duration plays exactly one full pass', async () => {
  expectSequence(await play(0), 16);
});

test('a deadline after one pass repeats the sequence and stops mid-pass', async () => {
  const clock = path.join(import.meta.dir, 'chafa-clock.ts');
  expectSequence(await play(0.875, graphics, ['--preload', clock]), 18);
});
