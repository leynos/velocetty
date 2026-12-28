/** @file Explain Electron launch timeouts using the per-stream markers and raw output tail. */
import type {spawn} from 'node:child_process';
import type {createSpawnOutputTracker} from './spawn-output';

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
  const markerStatus = markers.map(
    ([label, matcher]) => `${label}: ${outputTracker.hasOutput(matcher) ? 'seen' : 'missing'}`
  );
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
