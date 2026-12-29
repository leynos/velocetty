/** @file The start-up sequence shared by the production and lane entry points. */
import {app} from 'electron';
import {createLaunchDiagnostics} from './utils/launch-diagnostics.js';
import {buildLaunch, sshExecutable} from './openssh-adapter.js';
import {registerDesktopOpens} from './desktop-opens.js';
import {createDesktopSshLaunchPortFactory} from './desktop-ssh-launch.js';
import {createLaunchFailureReporter as createFailureReporter} from './launch-failure.js';
import type {WindowLaunchFailureFactory} from './launch-failure.js';

import {silentMarkerSink, type E2EMarkerSink} from './config/e2e-marker-sink.js';
import {configWriteState} from './config/config-write-state.js';
import {createNodeConfigFileSystem} from './config/node-config-file-port.js';
import {describeError} from './utils/error-code.js';

/**
 * Resolves whether the opt-in display diagnostic may run for one entry point.
 *
 * @param platform - The platform reported by the entry point.
 * @param setting - The diagnostic environment value supplied by the entry point.
 * @returns `true` only for Linux with an exact `1` opt-in.
 *
 * @example
 * ```ts
 * shouldEnableDisplayDiagnostics('linux', '1'); // true
 * shouldEnableDisplayDiagnostics('win32', '1'); // false
 * ```
 */
export const shouldEnableDisplayDiagnostics = (platform: string, setting: string | undefined): boolean =>
  platform === 'linux' && setting === '1';

/** What an entry point supplies to the shared start-up sequence. */
export type StartApplicationOptions = Readonly<{
  /**
   * Runs once the configuration is available and before the main process
   * modules load. The lane's entry point starts its instrumentation here; a
   * shipped build passes nothing.
   */
  readonly afterConfigurationSetup?: () => void;
  /**
   * Receives every marker this process reports.
   *
   * The entry point owns the decision, so no unit below it inspects the lane's
   * environment: both entry points select a sink from the lane flag, and a
   * launch outside the lane writes nothing.
   */
  readonly markerSink?: E2EMarkerSink;
  /** Whether this entry point selected the Linux display diagnostic. */
  readonly displayDiagnostics?: boolean;
}>;

/**
 * Initializes the configuration, then loads the main process modules.
 *
 * Configuration must be initialized before `./start.js` is imported. Node
 * evaluates a required module as soon as it is required, and several modules in
 * the tree below read the configuration while their own module body runs:
 * `./plugins` resolves the plugin and local-plugin lists, and `./session` reads
 * `useConpty`. Doing it here, inside the shared sequence, keeps that ordering
 * explicit instead of depending on where an import happens to sit relative to a
 * statement in a lower module.
 *
 * @param options - The marker sink this process reports through, and the
 * instrumentation to run once the configuration is available.
 *
 * @example
 * ```ts
 * await startApplication(); // an ordinary launch, silent marker sink
 * ```
 */
export const startApplication = async ({
  afterConfigurationSetup,
  markerSink = silentMarkerSink,
  displayDiagnostics = false
}: StartApplicationOptions = {}): Promise<void> => {
  try {
    if (displayDiagnostics) {
      const {observeFirstDisplay} = await import('./utils/display-diagnostics.js');
      observeFirstDisplay();
    }
    const log = {
      warn: (event: string, fields: Readonly<Record<string, string | number>>) => console.warn(event, fields),
      debug: (event: string, fields: Readonly<Record<string, string | number>>) => console.debug(event, fields)
    };
    const diagnostics = createLaunchDiagnostics(
      () => performance.now(),
      (sample, totals) => {
        console.debug('[desktop-open]', {sample, totals});
      },
      log
    );
    const sessionRuntime = {argv: [...process.argv], platform: process.platform};
    const executable = sshExecutable(sessionRuntime.platform, {SystemRoot: process.env.SystemRoot});
    const opens = registerDesktopOpens(app, sessionRuntime.platform, [...sessionRuntime.argv], {diagnostics, log});
    const createSshLaunchPort = createDesktopSshLaunchPortFactory({
      build: (destination) => buildLaunch(destination, executable),
      startupExit: diagnostics.startupExit
    });
    const createLaunchFailureReporter: WindowLaunchFailureFactory = ({
      notify,
      readLiveSessionCount,
      startLocalSession
    }) =>
      createFailureReporter({
        notify,
        readLiveSessionCount,
        startLocalSession: () => diagnostics.measure('recovery', startLocalSession),
        reportRecovery: diagnostics.recovery
      });
    const config = await import('./config.js');
    // One port for the whole process: the config root watches and sweeps
    // through it, and the main process hands the same instance to the
    // settings service and the plugin runtime.
    const fileSystem = createNodeConfigFileSystem();
    config.setup({markerSink, writeState: configWriteState, fileSystem});
    afterConfigurationSetup?.();

    // The main process takes the sink as an explicit argument, so the command
    // table and every window report through the sink this entry point chose
    // rather than through a channel the configuration root would have to hold.
    const {startMainProcess} = await import('./start.js');
    startMainProcess({markerSink, fileSystem, opens, createSshLaunchPort, createLaunchFailureReporter, sessionRuntime});
  } catch (error) {
    // The bounded description keeps a failed start-up diagnosable without
    // repeating a path or a secret the error message may quote. The stage and
    // category are fixed tokens, so support can tell a start-up failure from
    // the same error reported elsewhere.
    console.error('Failed to start Hyper.', {
      ...describeError(error),
      category: 'thrown',
      operation: 'startup'
    });
    process.exitCode = 1;
    app.quit();
  }
};
