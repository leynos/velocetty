/** @file Configure, wait for and stop Electron launch probes without owning their output. */
import type {spawn} from 'node:child_process';
import type {createSpawnOutputTracker} from './spawn-output';
import {withTimeout} from './electron-e2e-helpers';

/** Example: a local Linux launch keeps the sandbox unless explicitly disabled. */
export function sandboxArgs(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>) {
  return platform === 'linux' && (env.CI === 'true' || env.ELECTRON_DISABLE_SANDBOX === '1')
    ? ['--no-sandbox', '--disable-setuid-sandbox']
    : [];
}

export const waitForSpawnLaunch = async (spawned: ReturnType<typeof spawn>, timeoutMs: number) =>
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      if (spawned.pid) {
        resolve();
        return;
      }
      const onError = (error: Error) => {
        spawned.off('spawn', onSpawn);
        reject(error);
      };
      const onSpawn = () => {
        spawned.off('error', onError);
        resolve();
      };
      spawned.once('error', onError);
      spawned.once('spawn', onSpawn);
    }),
    timeoutMs
  );

export const waitForOptionalLaunchMarker = async (
  spawned: ReturnType<typeof spawn>,
  outputTracker: ReturnType<typeof createSpawnOutputTracker>,
  log: (message: string) => void,
  windowTimeoutMs: number
) => {
  try {
    await outputTracker.waitForSpawnOutput(/running in prod mode|electron will open/i, windowTimeoutMs);
  } catch (error) {
    if (spawned.exitCode != null) {
      throw new Error(
        `Electron exited before emitting launch markers. Exit code: ${spawned.exitCode}. Output:
${outputTracker.getOutput()}`
      );
    }

    const message = error instanceof Error ? error.message : String(error);
    log(`Proceeding without launch marker output after ${windowTimeoutMs}ms (${message}).`);
  }
};

export const waitForStability = async (durationMs: number) =>
  await withTimeout(
    new Promise<void>((resolve) => {
      setTimeout(() => resolve(), durationMs);
    }),
    // Add a small buffer so the outer timeout does not race the inner delay.
    durationMs + 100
  );

/** Example: await cleanupSpawnedProcess(context.spawned) after a launch test. */
export const cleanupSpawnedProcess = async (spawned: ReturnType<typeof spawn> | null) => {
  if (!spawned) {
    return;
  }
  spawned.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (spawned.exitCode == null) {
    spawned.kill('SIGKILL');
  }
};
