/**
 * @file Resolve the manual or CI replay arguments and local adapters.
 * The entry point in run.ts consumes these options. Tests can substitute a clock and profile without launching Electron.
 */
import {replayEvidence} from './run-evidence';
import {z} from 'zod';
import type {RunOptions} from './run';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {localPtyFiles} from './pty-files';

/** Example: bun test/replay/run.ts dist/replay hidden runs a hidden-tab restore. */
export function replayOptions(): RunOptions {
  const destination = process.argv[2];
  if (!destination) throw new Error('Pass a scratch evidence directory');
  const result = z.enum(['--soak', 'hidden', 'minimized', 'over-pool']).optional().safeParse(process.argv.at(3));
  if (!result.success) throw new Error('Unknown replay mode');
  const mode = result.data;
  return {
    destination,
    mode,
    executablePath: path.resolve('node_modules/electron/dist/electron'),
    entry: 'dist/app/e2e-entry.mjs',
    locale: 'C.UTF-8',
    createEvidence: replayEvidence,
    soakDurationMs: 600_000,
    fontConfigPath: path.resolve('test/replay/fonts.conf'),
    rendererUtilsPath: path.resolve('dist/app/utils/renderer-utils.js'),
    ptyFiles: localPtyFiles,
    now: () => performance.now(),
    launchApp: (options) => _electron.launch(options),
    readFixture: () => readFile(new URL('fixtures/synthetic-v1/trace.bin', import.meta.url)),
    createProfile: createIsolatedE2EEnvironment,
    observe: {
      visible: (samples) =>
        console.log(
          samples.map(({id, state}) => [id, state.buffer, state.cursor, state.lines.map((line) => line.text)])
        ),
      recovery: (report) => console.log(report.mode, report.latency, report.after.cursor)
    }
  };
}
