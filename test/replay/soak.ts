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

type CyclePorts<Sample, Result> = {
  reset: () => Promise<void>;
  capture: () => Promise<Sample[]>;
  verify: (samples: Sample[]) => void;
  sentinel: (last: Sample) => void;
  measure: (samples: Sample[], last: Sample, elapsed: number) => Promise<Result>;
};

/** Example: the first cycle uses the fresh probe, later ones reset before delivery. */
export function soakCycle<Sample, Result>(ports: CyclePorts<Sample, Result>) {
  let completed = false;
  return async (elapsed: () => number) => {
    if (completed) await ports.reset();
    const samples = await ports.capture();
    ports.verify(samples);
    const last = samples.at(-1);
    if (last === undefined) throw new Error('Empty replay cycle');
    ports.sentinel(last);
    const result = await ports.measure(samples, last, elapsed());
    completed = true;
    return result;
  };
}
