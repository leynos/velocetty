/**
 * @file Advance the isolated Chafa test subprocess by exactly one period per sleep.
 * This makes the second pass independent of wall-clock contention on CI.
 */
let elapsedMs = 0;
Object.defineProperty(performance, 'now', {value: () => elapsedMs});
Object.defineProperty(Bun, 'sleep', {
  value: async (periodMs: number) => {
    elapsedMs += periodMs;
    if (elapsedMs > 1000) throw new Error('Player continued beyond the test deadline');
  }
});
