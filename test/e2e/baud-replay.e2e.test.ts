/**
 * @file Run the bounded pinned corpus through Electron's Linux fast lane.
 * Give run.ts its own Xvfb so unrelated desktop tests can use their native
 * display size. nodejs.yml retains the report even when the oracle fails.
 */
import {isDeepStrictEqual} from 'node:util';
import {maximumFrameReads} from '../replay/frames';
import baseline from '../replay/baseline.json';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {readFile} from 'node:fs/promises';

const replayTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

// Playwright puts Electron in a separate process group. The Linux supervisor
// adopts detached children so the outer test can wait for all of them to exit.
async function runBounded(command: string[], seconds = 115) {
  await promisify(execFile)('python3', ['test/replay/bounded_xvfb.py', String(seconds), ...command], {
    env: {...process.env, WAYLAND_DISPLAY: ''}
  });
}

replayTest(
  'a forced timeout reaps even detached descendants',
  async () => {
    const child = 'import os,time; os.setsid(); print(os.getpid(), flush=True); time.sleep(30)';
    const parent = 'import subprocess,sys; subprocess.run([sys.executable, "-c", sys.argv[1]])';
    const result = await runBounded(['python3', '-c', parent, child], 5).then(
      () => ({code: 0, stdout: ''}),
      (error: unknown) => z.object({code: z.literal(124), stdout: z.string()}).parse(error)
    );
    expect(result.code).toBe(124);
    const pid = z.coerce.number().int().positive().parse(result.stdout.trim());
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH|no such process/i);
  },
  10_000
);

replayTest(
  'pinned synthetic PTY trace reaches the terminal and presented frame',
  async () => {
    const destination = path.resolve('dist/tmp/root/test/baud-replay');
    const command = [process.execPath, 'test/replay/run.ts', destination];
    await runBounded(command);
    const raw = await readFile(path.join(destination, 'samples.json'), 'utf8');
    const signature = z.object({cells: z.string(), picture: z.string()});
    const samples = z
      .array(
        z.object({
          id: z.string(),
          signature,
          attempts: z.number().int().positive().max(maximumFrameReads),
          delayed: z.boolean()
        })
      )
      .parse(JSON.parse(raw));
    expect(samples.map(({id}) => id)).toEqual(baseline.map(({id}) => id));
    for (const [index, sample] of samples.entries()) {
      const reference = baseline[index];
      expect(sample.signature.cells).toBe(reference.signature.cells);
      expect([reference.signature.picture, reference.hiddenCursorPicture]).toContain(sample.signature.picture);
      expect(sample.delayed).toBe(sample.attempts > 1);
    }
  },
  120_000
);

const observedPair = z.object({mounted: z.number(), reported: z.number(), unownedWebGL: z.number()});
const recoveryReport = z.object({
  mode: z.enum(['hidden', 'over-pool']),
  restoredContexts: z.literal(1),
  sampledPeak: z.literal(1),
  telemetryMismatch: z.boolean(),
  pairs: z.array(observedPair).min(3)
});

// Minimize requires a window manager. The bare Xvfb job exercises tab and split recovery.
for (const mode of ['hidden', 'over-pool'] as const) {
  replayTest(
    'restore the ' + mode + ' terminal with one live context',
    async () => {
      const destination = path.resolve('dist/tmp/root/test/baud-replay', mode);
      const command = [process.execPath, 'test/replay/run.ts', destination, mode];
      await runBounded(command);
      const contents = await readFile(path.join(destination, mode + '.json'), 'utf8');
      const report = recoveryReport.parse(JSON.parse(contents));
      expect(report.mode).toBe(mode);
      // #349 owns stale registrations after a split closes. Accept only that
      // measured discrepancy and insist the retained report declares it.
      expect(report.telemetryMismatch && mode !== 'over-pool').toBe(false);
      const stale = report.telemetryMismatch ? 1 : 0;
      const pair = {mounted: 1, reported: 1 + stale, unownedWebGL: stale};
      expect(report.pairs.slice(-3)).toEqual([pair, pair, pair]);
    },
    120_000
  );
}

const checkpoint = z.object({base: z.number(), x: z.number(), y: z.number()}).loose();
const borderTrial = z.object({
  trial: z
    .object({
      cols: z.literal([80, 81]),
      rows: z.number(),
      region: z.boolean(),
      wrap: z.boolean(),
      action: z.enum(['print', 'return', 'left', 'erase'])
    })
    .refine(({cols, rows}) => rows === (cols === 80 ? 24 : 25)),
  trace: z.array(z.object({expected: checkpoint})).min(1),
  observed: z.array(checkpoint).min(1)
});
const borderReport = z.object({
  backend: z.literal('Canvas'),
  passes: z.literal(20),
  trials: z.array(borderTrial).length(32)
});

function matchesTrace({trace, observed}: z.infer<typeof borderTrial>) {
  return isDeepStrictEqual(
    trace.map((step) => step.expected),
    observed
  );
}

replayTest(
  'the Canvas stress CLI retains the 32 matching delayed-wrap traces',
  async () => {
    const destination = path.resolve('dist/tmp/root/test/baud-replay/border-canvas');
    await runBounded([process.execPath, 'test/replay/run.ts', destination, 'border', 'canvas', 'stress'], 240);
    const raw = await readFile(path.join(destination, 'border.json'), 'utf8');
    const {trials} = borderReport.parse(JSON.parse(raw));
    // Two geometries, two region modes, two wrap modes and four actions.
    expect(new Set(trials.map(({trial}) => JSON.stringify(trial))).size).toBe(32);
    expect(trials.every((trial) => matchesTrace(trial))).toBe(true);
    const trial = trials.at(0);
    const first = trial?.observed.at(0);
    if (!trial || !first) throw new Error('No checkpoint for the negative control');
    first.base += 1;
    expect(matchesTrace(trial)).toBe(false);
  },
  250_000
);
