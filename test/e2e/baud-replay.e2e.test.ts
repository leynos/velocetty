/**
 * @file Run the bounded pinned corpus through Electron's Linux fast lane.
 * Give run.ts its own Xvfb so unrelated desktop tests can use their native
 * display size. nodejs.yml retains the report even when the oracle fails.
 */
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {readFile} from 'node:fs/promises';

const replayTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

replayTest(
  'pinned synthetic PTY trace reaches the terminal and presented frame',
  async () => {
    const destination = path.resolve('dist/tmp/root/test/baud-replay');
    const command = [process.execPath, 'test/replay/run.ts', destination];
    await promisify(execFile)('xvfb-run', ['-a', '-s', '-screen 0 640x480x24', ...command], {
      env: {...process.env, WAYLAND_DISPLAY: ''},
      timeout: 115_000
    });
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
      await promisify(execFile)('xvfb-run', ['-a', '-s', '-screen 0 640x480x24', ...command], {
        env: {...process.env, WAYLAND_DISPLAY: ''},
        timeout: 115_000
      });
      const contents = await readFile(path.join(destination, mode + '.json'), 'utf8');
      const report = recoveryReport.parse(JSON.parse(contents));
      expect(report.mode).toBe(mode);
      // #349 owns stale registrations after a split closes. Accept only that
      // measured discrepancy and insist the retained report declares it.
      if (report.telemetryMismatch) expect(mode).toBe('over-pool');
      const stale = report.telemetryMismatch ? 1 : 0;
      const pair = {mounted: 1, reported: 1 + stale, unownedWebGL: stale};
      expect(report.pairs.slice(-3)).toEqual([pair, pair, pair]);
    },
    120_000
  );
}
