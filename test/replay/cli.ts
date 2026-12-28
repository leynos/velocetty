/**
 * @file Resolve the manual or CI replay arguments and local adapters.
 * The entry point in run.ts consumes these options. Tests can substitute a clock and profile without launching Electron.
 */
import xterm from '../../node_modules/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {fileBorderEvidenceWriter} from './border-evidence';
import {replayEvidence} from './run-evidence';
import {z} from 'zod';
import {selectPass, type ReplayRequest} from './run';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {localPtyFiles} from './pty-files';
import {visiblePorts} from './visible-ports';
import {replayPtyCommands} from './pty-runtime';
import {resetProbe} from './probe';
import {recovery} from './recovery';
import {checkpointPassSteps} from './replay-checkpoints';
import {verify, assertFinalSentinel} from './compare';
import {replayBackendSettings, type ReplayBackend} from './backend-settings';

/** Example: bun test/replay/run.ts dist/replay hidden runs a hidden-tab restore. */
export function replayOptions(argv: readonly string[] = process.argv): ReplayRequest {
  const destination = argv[2];
  if (!destination) throw new Error('Pass a scratch evidence directory');
  const result = z.enum(['--soak', 'hidden', 'minimized', 'over-pool', 'border']).optional().safeParse(argv.at(3));
  if (!result.success) throw new Error('Unknown replay mode');
  const mode = result.data;
  const backend: ReplayBackend = z.enum(['canvas', 'dom', 'webgl']).default('webgl').parse(argv.at(4));
  const backendSettings = replayBackendSettings(backend);
  return {
    launch: {
      backend,
      chromiumArgs: backendSettings.chromiumArgs,
      seed: JSON.stringify({
        config: {
          shell: '/bin/bash',
          shellArgs: ['--noprofile', '--norc'],
          fontFamily: 'DejaVu Sans Mono',
          fontSize: 14,
          webGLRenderer: backendSettings.webGLRenderer,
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
      pass: selectPass(mode, argv[5] === 'stress' ? 20 : 1),
      soakDurationMs: 600_000,
      rendererUtilsPath: path.resolve('dist/app/utils/renderer-utils.js')
    },
    ports: {
      border: {evidence: fileBorderEvidenceWriter, logger: console},
      evidence: {createEvidence: replayEvidence},
      pty: localPtyFiles,
      clock: {now: () => performance.now()},
      visible: visiblePorts,
      commands: {prepare: replayPtyCommands.prepare, resetProbe, recovery},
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
