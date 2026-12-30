/** @file Report only fixed packaged PTY stages across the Xvfb subprocess boundary. */
import {isObject, isString} from '@shared/types/guards';

const stages = [
  'launch',
  'renderer',
  'prompt',
  'initial stty',
  'native resize',
  'resized stty',
  'exit',
  'cleanup'
] as const;
type Stage = (typeof stages)[number];

/** For example, emit "PTY stage: native resize" before changing the window size. */
export function markStage(stage: Stage): void {
  console.log(`PTY stage: ${stage}`);
}

/**
 * Bound diagnostics to known markers, even if Electron prints arbitrary logs.
 * For example, a failure after the prompt and initial read reports "initial stty".
 */
export function lastStage(error: unknown): string {
  if (!isObject(error) || !('stdout' in error)) return 'supervisor';
  if (!isString(error.stdout)) return 'supervisor';
  let latest = 'supervisor';
  for (const line of error.stdout.split('\n')) {
    const stage = stages.find((candidate) => line === `PTY stage: ${candidate}`);
    if (stage) latest = stage;
  }
  return latest;
}
