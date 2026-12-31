/**
 * @file Resolve the manual or CI replay arguments and local adapters.
 * The entry point in run.ts consumes these options. Tests can substitute a clock and profile without launching Electron.
 */
import xterm from '../../node_modules/@xterm/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {replayEvidence} from './run-evidence';
import {z} from 'zod';
import {selectPass, type ReplayRequest} from './run';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {localPtyFiles} from './pty-files';
import {visiblePorts} from './visible-ports';
import {baselineFor} from './visible-references';
import {exerciseLoss} from './loss';
import {replayPtyCommands} from './pty-runtime';
import {resetProbe} from './probe';
import {recovery} from './recovery';
import {checkpointPassSteps} from './replay-checkpoints';
import {verify, assertFinalSentinel} from './compare';

function replayArguments(args: readonly string[]) {
  const [destination, pass, ...renderer] = args;
  if (!destination) throw new Error('Pass a scratch evidence directory');
  const result = z.enum(['trace', 'loss', '--soak', 'hidden', 'minimized', 'over-pool']).optional().safeParse(pass);
  if (!result.success) throw new Error('Unknown replay mode');
  const mode = result.data;
  const allowed = mode === 'trace' ? z.enum(['dom', 'webgl']) : z.literal('webgl');
  const backend = z.array(allowed).max(1).safeParse(renderer);
  if (!backend.success) throw new Error('Expected webgl or trace dom');
  return {destination, mode, renderer: backend.data[0] ?? 'webgl'};
}

/** Example: bun test/replay/run.ts dist/replay hidden runs a hidden-tab restore. */
export function replayOptions(args: readonly string[] = process.argv.slice(2)): ReplayRequest {
  const {destination, mode, renderer} = replayArguments(args);
  const visible =
    renderer === 'webgl'
      ? visiblePorts
      : {...visiblePorts, references: {...visiblePorts.references, baseline: baselineFor(renderer)}};
  return {
    launch: {
      seed: JSON.stringify({
        config: {
          shell: '/bin/bash',
          shellArgs: ['--noprofile', '--norc'],
          fontFamily: 'DejaVu Sans Mono',
          fontSize: 14,
          webGLRenderer: renderer === 'webgl',
          webGLRendererMaxContexts: 1
        },
        plugins: [],
        localPlugins: []
      }),
      executablePath: path.resolve('node_modules/electron/dist/electron'),
      entry: 'dist/app/e2e-entry.mjs',
      locale: 'C.UTF-8',

      fontConfigPath: path.resolve('test/replay/fonts.conf')
    },
    config: {
      dependencies: {xterm: xterm.version, nodePty: pty.version, electronMksnapshot: snapshotTool.version},
      destination,
      pass: selectPass(mode),
      soakDurationMs: 600_000,
      rendererUtilsPath: path.resolve('dist/app/utils/renderer-utils.js')
    },
    ports: {
      evidence: {createEvidence: replayEvidence},
      pty: localPtyFiles,
      clock: {now: () => performance.now()},
      visible,
      commands: {prepare: replayPtyCommands.prepare, resetProbe, recovery, exerciseLoss},
      soak: {...checkpointPassSteps, verify, assertFinalSentinel},
      launch: {launchApp: (options) => _electron.launch(options), createProfile: createIsolatedE2EEnvironment},
      fixture: {readFixture: () => readFile(new URL('fixtures/synthetic-v1/trace.bin', import.meta.url))}
    },
    observe: {
      visible: (samples) =>
        console.log(
          samples.map(({id, state}) => [id, state.buffer, state.cursor, state.lines.map((line) => line.text)])
        ),
      recovery: (report) => console.log(report.mode, report.latency, report.after.cursor)
    }
  };
}
