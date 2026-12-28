/**
 * @file Track the spawn driver's process output and explain readiness timeouts.
 *
 * The fast lane and the seeded console probe share the same marker parser.
 * Recording partial writes before matching preserves split diagnostic lines.
 */
import type {spawn} from 'node:child_process';
import {extractRendererErrorMessage, isNonCriticalRendererError, withTimeout} from './electron-e2e-helpers';
const debugE2E = process.env.E2E_DEBUG === '1';

export const createSpawnOutputTracker = () => {
  let spawnOutput = '';
  let outputWatchers: Array<{matcher: RegExp; resolve: () => void}> = [];

  const notifyOutputWatchers = () => {
    outputWatchers.forEach((watcher) => {
      if (watcher.matcher.test(spawnOutput)) {
        watcher.resolve();
      }
    });
  };

  const appendOutputChunk = (chunk: string) => {
    spawnOutput += chunk;
    notifyOutputWatchers();
  };

  const waitForSpawnOutput = async (matcher: RegExp, timeoutMs: number) =>
    await withTimeout(
      new Promise<void>((resolve) => {
        if (matcher.test(spawnOutput)) {
          resolve();
          return;
        }
        const watcher = {
          matcher,
          resolve: () => {
            outputWatchers = outputWatchers.filter((entry) => entry !== watcher);
            resolve();
          }
        };
        outputWatchers.push(watcher);
      }),
      timeoutMs
    );

  const extractCriticalRendererErrors = () =>
    spawnOutput
      .split('\n')
      .filter((line) => line.includes('[e2e][renderer-error]') && line.trim().length > 0)
      .map((line) => extractRendererErrorMessage(line))
      .filter((message) => !isNonCriticalRendererError(message));

  return {
    appendOutputChunk,
    extractCriticalRendererErrors,
    getOutput: () => spawnOutput,
    waitForSpawnOutput
  };
};

/**
 * Decode each pipe independently so a read ending inside a UTF-8 sequence
 * never combines with bytes from the other stream.
 * @example setupSpawnOutputHandlers(child, tracker) preserves split emoji in renderer errors.
 */
export const setupSpawnOutputHandlers = (
  spawned: Pick<ReturnType<typeof spawn>, 'stdout' | 'stderr'>,
  outputTracker: ReturnType<typeof createSpawnOutputTracker>
) => {
  spawned.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    outputTracker.appendOutputChunk(chunk);
    if (debugE2E) {
      process.stdout.write(chunk);
    }
  });
  spawned.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    outputTracker.appendOutputChunk(chunk);
    if (debugE2E) {
      process.stderr.write(chunk);
    }
  });
};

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

interface DiagnosticContext {
  spawned: ReturnType<typeof spawn> | null;
  outputTracker: ReturnType<typeof createSpawnOutputTracker>;
  timeoutMs: number;
  error: unknown;
}

const buildTimeoutDiagnostics = (modeLabel: string, modeMarker: RegExp, context: DiagnosticContext) => {
  const {spawned, outputTracker, timeoutMs, error} = context;
  const output = outputTracker.getOutput();
  const runningModeLabel = modeLabel === 'Packaged' ? 'running in prod mode' : 'running in dev mode';
  const markers = [
    [runningModeLabel, modeMarker],
    ['electron will open', /electron will open/i],
    ['[e2e] renderer-ready', /\[e2e\] renderer-ready/i]
  ] as const;
  const markerStatus = markers.map(([label, matcher]) => `${label}: ${matcher.test(output) ? 'seen' : 'missing'}`);
  const waitError = error instanceof Error ? error.message : String(error);
  const spawnState = spawned
    ? `pid=${spawned.pid ?? 'unknown'} exitCode=${spawned.exitCode ?? 'null'} signalCode=${spawned.signalCode ?? 'null'} killed=${spawned.killed}`
    : 'spawned process: null';
  const outputTail = output.split('\n').slice(-120).join('\n').slice(-16_000);
  const lines = [
    `${modeLabel} Electron did not emit [e2e] renderer-ready within ${timeoutMs}ms.`,
    `Underlying wait error: ${waitError}`,
    `Spawn state: ${spawnState}`,
    `Marker status: ${markerStatus.join(', ')}`,
    'Output tail (last 120 lines, max 16000 chars):',
    outputTail
  ];
  return lines.join('\n');
};

export const buildPackagedTimeoutDiagnostics = (
  spawned: ReturnType<typeof spawn>,
  outputTracker: ReturnType<typeof createSpawnOutputTracker>,
  timeoutMs: number,
  error: unknown
) => {
  return buildTimeoutDiagnostics('Packaged', /running in prod mode/i, {spawned, outputTracker, timeoutMs, error});
};

export const buildDevelopmentTimeoutDiagnostics = (
  spawned: ReturnType<typeof spawn> | null,
  outputTracker: ReturnType<typeof createSpawnOutputTracker>,
  timeoutMs: number,
  error: unknown
) => {
  return buildTimeoutDiagnostics('Development', /running in dev mode/i, {spawned, outputTracker, timeoutMs, error});
};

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
