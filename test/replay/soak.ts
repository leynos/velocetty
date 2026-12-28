/**
 * @file Run complete replay cycles against an injected monotonic clock.
 * run.ts supplies the actual replay and clock. Injecting both lets replay-
 * comparison.test.ts check the stopping condition without waiting ten minutes.
 */

/** Example: repeatSoak(now, 600_000, cycle, save) persists each complete cycle, including the last. */
export async function repeatSoak<T>(
  now: () => number,
  durationMs: number,
  cycle: (elapsedMs: () => number) => Promise<T>,
  save: (runs: readonly T[]) => Promise<void>
) {
  const start = now();
  const elapsedMs = () => now() - start;
  const runs: T[] = [];
  do {
    runs.push(await cycle(elapsedMs));
    await save(runs);
  } while (elapsedMs() < durationMs);
}
