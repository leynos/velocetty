/**
 * @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md.
 * The fast lane drives pty.ts and probe.ts through visible checkpoints. Manual runs
 * use recovery.ts or soak.ts for longer investigations.
 */
import {digest} from './digest';
import manifest from './fixtures/synthetic-v1/manifest.json';
import type {replayEvidence} from './run-evidence';
import {dispatchPass, replayPasses, type Observers} from './replay-passes';
import {setup, afterFailure, type LaunchPorts, type LaunchSettings} from './replay-profile';
import type {PtyFiles} from './pty-files';
import type {RecoveryMode} from './surfaces';

export type ReplayRequest = {
  launch: LaunchSettings;
  config: {
    mode?: RecoveryMode | '--soak' | undefined;
    dependencies: import('./replay-passes').Session['dependencies'];
    destination: string;
    rendererUtilsPath: string;
    soakDurationMs: number;
  };
  ports: {
    launch: LaunchPorts;
    fixture: {readFixture: () => Promise<Buffer>};
    clock: {now: () => number};
    pty: PtyFiles;
    visible: import('./replay-visible').VisiblePorts;
    commands: import('./replay-passes').Session['commands'];
    soak: import('./replay-passes').Session['soak'];
    evidence: {createEvidence: typeof replayEvidence};
  };
  observe: Observers;
};
async function startReplay(
  {launch, config, ports}: Pick<ReplayRequest, 'launch' | 'config' | 'ports'>,
  evidence: ReturnType<typeof replayEvidence>
) {
  try {
    const trace = await ports.fixture.readFixture();
    if (digest(trace) !== manifest.rawBytes.sha256) throw new Error('Fixture hash changed');
    return {...(await setup(launch, ports.launch)), trace};
  } catch (error) {
    await afterFailure('write report', () => evidence.failure(config.mode, manifest.rawBytes, error));
    throw error;
  }
}

/** Example: runReplay(options) closes the app and temporary profile after the selected pass. */
export async function runReplay(options: ReplayRequest, passes = replayPasses) {
  const {config, ports, observe} = options;
  const {destination, mode, soakDurationMs} = config;
  const {now} = ports.clock;
  const evidence = ports.evidence.createEvidence(destination);
  await evidence.prepare();
  const {app, profile, trace} = await startReplay(options, evidence);
  try {
    const page = await app.firstWindow();
    const session = {
      visible: ports.visible,
      commands: ports.commands,
      soak: ports.soak,
      app,
      page,
      home: profile.tempHome,
      dependencies: config.dependencies,
      trace,
      destination,
      now,
      rendererUtilsPath: config.rendererUtilsPath,
      lang: options.launch.locale,
      ptyFiles: ports.pty
    };
    await dispatchPass({session, evidence, soakDurationMs, onVisible: observe.visible}, passes, mode, observe.recovery);
  } catch (error) {
    await afterFailure('write report', () => evidence.failure(mode, manifest.rawBytes, error));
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
