/** @file Parse the Chafa playback arguments consumed by play.ts. */
function numericOption(args: readonly string[], prefix: string, fallback: number) {
  const argument = args.find((value) => value.startsWith(prefix));
  if (argument === undefined) return fallback;
  const value = argument.slice(prefix.length).trim();
  return value ? Number(value) : Number.NaN;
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
