/**
 * @file Validate playback arguments and fixture bytes before play.ts writes
 * any Chafa frames to the terminal.
 */
import {createHash} from 'node:crypto';

function numericOption(args: readonly string[], prefix: string, fallback: number) {
  const argument = args.find((value) => value.startsWith(prefix));
  return Number(argument?.slice(prefix.length) ?? fallback);
}

function isFiniteAtLeast(value: number, minimum: number) {
  return Number.isFinite(value) && value >= minimum;
}

/** For example, ['chafa'] selects a single pass with a 700 ms period. */
export function parsePlayerOptions(args: readonly string[]) {
  const workload = args[0];
  if (workload !== 'chafa') throw new Error('Available workload: chafa');
  const durationSeconds = numericOption(args, '--duration=', 0);
  const periodMs = numericOption(args, '--period-ms=', 700);
  if (!isFiniteAtLeast(durationSeconds, 0)) throw new Error('Invalid duration');
  if (!isFiniteAtLeast(periodMs, 50)) throw new Error('Invalid period');
  return {durationSeconds, periodMs};
}

/** For example, reject a modified zoom trace even if its filename matches. */
export function verifyTrace(bytes: Uint8Array, trace: {path: string; sha256: string}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== trace.sha256) throw new Error(`Trace digest mismatch: ${trace.path}`);
}
