/** @file Count decorator failures by phase and bounded category without retaining third-party data. */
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

type Phase = 'load' | 'unload' | 'registration' | 'reload';

/** Example: read a copy of the counters without exposing their backing map. */
export function createDecoratorCounters() {
  const counts = new Map<string, number>();
  return {
    record(phase: Phase, error: unknown) {
      const category = error === 'invalid-module' && phase === 'load' ? 'invalid-module' : errorCategory(error);
      const key = `${phase}:${category}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return {category, count};
    },
    snapshot: () => new Map(counts)
  };
}

export const decoratorCounters = createDecoratorCounters();
