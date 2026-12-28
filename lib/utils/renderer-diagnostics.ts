/**
 * @file Create private counters for renderer decorator failures.
 * plugins.ts owns one counter instance and injects it into the renderer loader,
 * while tests can create independent instances without shared process state.
 */
const knownErrorNames = new Set([
  'AggregateError',
  'EvalError',
  'Error',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError'
]);

/** Example: an unrecognized error name is reduced to Error before logging. */
export const errorCategory = (error: unknown): string => {
  if (!(error instanceof Error)) return 'UnknownError';
  return knownErrorNames.has(error.name) ? error.name : 'Error';
};

export type DecoratorPhase = 'load' | 'unload' | 'registration' | 'reload';
export type DecoratorCounterPort = Readonly<{
  record: (phase: DecoratorPhase, error: unknown) => Readonly<{category: string; count: number}>;
}>;

/** Example: read a copy of the counters without exposing their backing map. */
export function createDecoratorCounters(): DecoratorCounterPort & Readonly<{snapshot: () => Map<string, number>}> {
  const counts = new Map<string, number>();
  return {
    record(phase: DecoratorPhase, error: unknown) {
      const category = error === 'invalid-module' && phase === 'load' ? 'invalid-module' : errorCategory(error);
      const key = `${phase}:${category}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return {category, count};
    },
    snapshot: () => new Map(counts)
  };
}
