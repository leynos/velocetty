/**
 * @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md.
 * The fast lane drives pty.ts and probe.ts through visible checkpoints. Manual runs
 * use recovery.ts or replay-soak.ts for longer investigations.
 */
import {digest} from './digest';
import manifest from './fixtures/synthetic-v1/manifest.json';
import type {replayEvidence} from './run-evidence';
import {replayPasses, type Observers} from './replay-passes';
import {setup, afterFailure, type LaunchPorts, type LaunchSettings} from './replay-profile';
import type {PtyFiles} from './pty-files';
import type {RecoveryMode} from './surfaces';

type StartupPorts = Readonly<{
  launch: LaunchPorts;
  fixture: {readFixture: () => Promise<Buffer>};
  evidence: {createEvidence: typeof replayEvidence};
}>;

type MeasurementPorts = Readonly<{
  border: import('./border').BorderRunPorts;
  clock: {now: () => number};
  pty: PtyFiles;
  visible: import('./replay-visible').VisiblePorts;
  commands: import('./replay-passes').ReplayCommands;
  soak: import('./replay-passes').SoakPorts;
}>;

export type ReplaySelection =
  | {kind: 'border'; passes: number}
  | {kind: 'visible'}
  | {kind: 'soak'}
  | {kind: 'recovery'; mode: RecoveryMode};

/** Example: selectPass('--soak') chooses a repeated run, never a recovery mode. */
export function selectPass(mode?: RecoveryMode | '--soak' | 'border', passes = 1): ReplaySelection {
  if (mode === 'border') return {kind: 'border', passes};
  if (mode === undefined) return {kind: 'visible'};
  if (mode === '--soak') return {kind: 'soak'};
  return {kind: 'recovery', mode};
}

// Preserve the original CLI label in failure.json for existing evidence readers.
function failureLabel(pass: ReplaySelection) {
  if (pass.kind === 'border') return 'border';
  if (pass.kind === 'recovery') return pass.mode;
  return pass.kind === 'soak' ? '--soak' : undefined;
}

export type ReplayRequest = {
  launch: LaunchSettings;
  config: {
    pass: ReplaySelection;
    dependencies: import('./replay-passes').Session['dependencies'];
    destination: string;
    rendererUtilsPath: string;
    soakDurationMs: number;
  };
  ports: StartupPorts & MeasurementPorts;
  observe: Observers;
};
async function startReplay(
  {
    launch,
    config,
    ports
  }: {
    launch: LaunchSettings;
    config: Pick<ReplayRequest['config'], 'pass'>;
    ports: Pick<StartupPorts, 'fixture' | 'launch'>;
  },
  evidence: ReturnType<typeof replayEvidence>
) {
  try {
    const trace = await ports.fixture.readFixture();
    if (digest(trace) !== manifest.rawBytes.sha256) throw new Error('Fixture hash changed');
    return {...(await setup(launch, ports.launch)), trace};
  } catch (error) {
    await afterFailure('write report', () => evidence.failure(failureLabel(config.pass), manifest.rawBytes, error));
    throw error;
  }
}

/** Example: runReplay(options) closes the app and temporary profile after the selected pass. */
export async function runReplay(options: ReplayRequest, passes = replayPasses) {
  const {config, ports, observe} = options;
  const {destination, pass, soakDurationMs} = config;
  const {now} = ports.clock;
  const evidence = ports.evidence.createEvidence(destination);
  await evidence.prepare();
  const {app, profile, trace} = await startReplay(options, evidence);
  try {
    const page = await app.firstWindow();
    const surface = {
      app,
      page,
      home: profile.tempHome,
      trace,
      now,
      rendererUtilsPath: config.rendererUtilsPath,
      lang: options.launch.locale,
      ptyFiles: ports.pty
    };
    const {prepare} = ports.commands;
    if (pass.kind === 'border') {
      await passes.border({
        ports: ports.border,
        session: {...surface, commands: {prepare}, destination},
        border: {passes: pass.passes, backend: options.launch.backend}
      });
    } else if (pass.kind === 'recovery') {
      const commands = {prepare, recovery: ports.commands.recovery};
      observe.recovery(await passes.recover({...surface, destination, commands}, pass.mode));
    } else {
      const visible = {...surface, visible: ports.visible, dependencies: config.dependencies};
      const output = {evidence, onVisible: observe.visible};
      if (pass.kind === 'soak') {
        const commands = {prepare, resetProbe: ports.commands.resetProbe};
        await passes.soak({...output, session: {...visible, commands, soak: ports.soak}, soakDurationMs});
      } else {
        const {deliverCheckpoint, readCheckpoint, readLocale, verifyCheckpointDelivery, paintAndMeasureCheckpoint} =
          ports.soak;
        const soak = {
          deliverCheckpoint,
          readCheckpoint,
          readLocale,
          verifyCheckpointDelivery,
          paintAndMeasureCheckpoint
        };
        await passes.visible({...output, session: {...visible, commands: {prepare}, soak}});
      }
    }
  } catch (error) {
    await afterFailure('write report', () => evidence.failure(failureLabel(pass), manifest.rawBytes, error));
    await afterFailure('close Electron', () => app.close());
    await afterFailure('remove profile', () => profile.cleanup());
    throw error;
  }
  await app.close().finally(() => profile.cleanup());
}

if (import.meta.main) {
  const {replayOptions} = await import('./cli');
  await runReplay(replayOptions());
}
