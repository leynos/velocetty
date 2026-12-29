/**
 * @file Exercise play.ts through its subprocess boundary and injected clock.
 * The corruption test copies the player and fixtures to keep reviewed bytes intact.
 */
import {expect, test} from 'bun:test';
import {appendFile, copyFile, cp, mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import {fastCheckRunCount} from '../../testUtils/fast-check-runs';
import {playFrames} from '../../replay/graphics/play';
import {loadFrames} from '../../replay/graphics/chafa-manifest';
import manifest from '../../replay/graphics/fixtures/chafa/manifest.json';

const graphics = path.resolve(import.meta.dir, '../../replay/graphics');
const fixtureDir = 'fixtures/chafa';

async function play(seconds: number, directory = graphics) {
  const args = [process.execPath, path.join(directory, 'play.ts'), 'chafa', '--period-ms=50', `--duration=${seconds}`];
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
    for (const file of ['play.ts', 'chafa-options.ts', 'chafa-manifest.ts'])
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

function expectSequence(stdout: string, count: number) {
  const labels = manifest.frames.flatMap((frame, index) =>
    frame.traces.map(({symbol}) => `BAUD-CHAFA-${index}-${symbol.toUpperCase()}`)
  );
  const expected = Array.from({length: count}, (_, index) => labels[index % labels.length]);
  const played = stdout.match(/BAUD-CHAFA-\d+-[A-Z]+/g) ?? [];
  expect([...played]).toEqual(expected);
  expect(stdout.trimEnd().endsWith(`BAUD-CHAFA-FINAL-${count}\x1B[K`)).toBe(true);
}

test('a duration shorter than one period stops after the first frame', async () => {
  const result = await play(0.001);
  expect(result.status).toBe(0);
  expectSequence(result.stdout, 1);
});

test('zero duration plays exactly one full pass', async () => {
  const result = await play(0);
  expect(result.status).toBe(0);
  expectSequence(result.stdout, 16);
});

async function timedPlayback(frames: Awaited<ReturnType<typeof loadFrames>>, durationMs: number, periodMs: number) {
  let elapsed = 0;
  const chunks: string[] = [];
  await playFrames({
    frames,
    periodMs,
    durationSeconds: durationMs / 1000,
    now: () => elapsed,
    sleep: async (ms) => {
      expect(ms).toBe(periodMs);
      elapsed += ms;
      if (elapsed > Math.max(frames.length * periodMs, durationMs + periodMs))
        throw new Error('Exceeded playback deadline');
    },
    write: (chunk) => chunks.push(Buffer.from(chunk).toString())
  });
  return chunks.join('');
}

test('a deadline after one pass repeats the sequence and stops mid-pass', async () => {
  const frames = await loadFrames(path.join(graphics, fixtureDir));
  expectSequence(await timedPlayback(frames, 875, 50), 18);
});

test('playback wraps at the sequence boundary and stops at the first period reaching the deadline', async () => {
  const frames = manifest.frames.flatMap((frame, index) =>
    frame.traces.map(({symbol}) => ({
      bytes: Buffer.from('X'),
      label: `BAUD-CHAFA-${index}-${symbol.toUpperCase()}`
    }))
  );
  // Eighths of a second have an exact binary representation, including period boundaries.
  const duration = fc.integer({min: 0, max: 16}).map((ticks) => ticks * 125);
  const period = fc.integer({min: 50, max: 700});
  await fc.assert(
    fc.asyncProperty(duration, period, async (ms, periodMs) => {
      const expected = ms === 0 ? frames.length : Math.ceil(ms / periodMs);
      expectSequence(await timedPlayback(frames, ms, periodMs), expected);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
