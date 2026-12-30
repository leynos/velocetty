/**
 * @file Run the bounded pinned corpus through Electron's Linux fast lane.
 * Give run.ts its own Xvfb so unrelated desktop tests can use their native
 * display size. nodejs.yml retains the report even when the oracle fails.
 */
import {maximumFrameReads} from '../replay/frames';
import {baselineFor} from '../replay/visible-references';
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

for (const renderer of ['webgl', 'dom'] as const) {
  replayTest(
    `pinned synthetic PTY trace reaches the terminal and presented frame on ${renderer}`,
    async () => {
      const destination = path.resolve('dist/tmp/root/test/baud-replay', renderer === 'dom' ? 'dom' : '.');
      const command = [process.execPath, 'test/replay/run.ts', destination];
      if (renderer === 'dom') command.push('trace', renderer);
      await runBounded(command);
      const baseline = baselineFor(renderer);
      const raw = await readFile(path.join(destination, 'samples.json'), 'utf8');
      const signature = z.object({cells: z.string(), picture: z.string()});
      const samples = z
        .array(
          z.object({
            id: z.string(),
            signature,
            contexts: z.number().int().nonnegative(),
            attempts: z.number().int().positive().max(maximumFrameReads),
            delayed: z.boolean()
          })
        )
        .parse(JSON.parse(raw));
      expect(samples.map(({id}) => id)).toEqual(baseline.map(({id}) => id));
      for (const [index, sample] of samples.entries()) {
        const reference = baseline[index];
        expect(sample.contexts).toBe(renderer === 'dom' ? 0 : 1);
        expect(sample.signature.cells).toBe(reference.signature.cells);
        expect([
          reference.signature.picture,
          'hiddenCursorPicture' in reference ? reference.hiddenCursorPicture : undefined
        ]).toContain(sample.signature.picture);
        expect(sample.delayed).toBe(sample.attempts > 1);
      }
    },
    120_000
  );
}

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

replayTest(
  'three real WebGL losses fall back to DOM and recover the terminal',
  async () => {
    const destination = path.resolve('dist/tmp/root/test/baud-replay/loss');
    await runBounded([process.execPath, 'test/replay/run.ts', destination, 'loss']);
    const report = await readFile(path.join(destination, 'loss.json'), 'utf8');
    const webgl = {contexts: 1, domRows: 0};
    const dom = {contexts: 0, domRows: 1};
    const cycle = {
      before: expect.objectContaining({start: webgl, end: webgl}),
      during: expect.objectContaining({start: dom, end: dom}),
      after: expect.objectContaining({start: webgl, end: webgl})
    };
    expect(JSON.parse(report)).toEqual([cycle, cycle, cycle]);
  },
  120_000
);
