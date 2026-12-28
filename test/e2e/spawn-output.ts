/**
 * @file Track the spawn driver's process output and explain readiness timeouts.
 *
 * The fast lane and the seeded console probe share the same marker parser.
 * Keep the raw arrival order for debugging. Match each decoded stream separately
 * so an interleaved warning cannot create or interrupt a marker on the other pipe.
 */
import type {spawn} from 'node:child_process';
import {withTimeout} from './electron-e2e-helpers';
import {criticalRendererErrors} from './renderer-error-detection';

export const createSpawnOutputTracker = () => {
  let spawnOutput = '';
  const pipes = {stdout: '', stderr: ''};
  const hasOutput = (matcher: RegExp) => pipes.stdout.search(matcher) >= 0 || pipes.stderr.search(matcher) >= 0;

  // Group by pipe for line filters. Preserve the final partial line from each
  // pipe even when the child closes without emitting a trailing newline.
  const getDiagnosticOutput = () => {
    const {stdout, stderr} = pipes;
    if (!stdout || !stderr) return stdout || stderr;
    const separator = stdout.endsWith('\n') ? '' : '\n';
    return `${stdout}${separator}${stderr}`;
  };

  let outputWatchers: Array<{matcher: RegExp; resolve: () => void}> = [];

  const notifyOutputWatchers = () => {
    outputWatchers.forEach((watcher) => {
      if (hasOutput(watcher.matcher)) {
        watcher.resolve();
      }
    });
  };

  const appendOutputChunk = (chunk: string, pipe: keyof typeof pipes = 'stdout') => {
    pipes[pipe] += chunk;
    spawnOutput += chunk;
    notifyOutputWatchers();
  };

  const waitForSpawnOutput = async (matcher: RegExp, timeoutMs: number) =>
    await withTimeout(
      new Promise<void>((resolve) => {
        if (hasOutput(matcher)) {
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

  return {
    appendOutputChunk,
    extractCriticalRendererErrors: () => criticalRendererErrors(getDiagnosticOutput()),
    getDiagnosticOutput,
    getOutput: () => spawnOutput,
    hasOutput,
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
  outputTracker: ReturnType<typeof createSpawnOutputTracker>,
  debugE2E = false
) => {
  spawned.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    outputTracker.appendOutputChunk(chunk, 'stdout');
    if (debugE2E) {
      process.stdout.write(chunk);
    }
  });
  spawned.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    outputTracker.appendOutputChunk(chunk, 'stderr');
    if (debugE2E) {
      process.stderr.write(chunk);
    }
  });
};
