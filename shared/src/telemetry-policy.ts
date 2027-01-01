/** @file Shared PTY thresholds and metric admission without clocks or queues. */
import {clampFiniteMetric} from './metric-range.js';
export {increment} from './metric-range.js';

export const PTY_BATCH_DURATION_MS = 16;
export const PTY_BATCH_MAX_BYTES = 200 * 1024;
export const LONG_FRAME_THRESHOLD_MS = 16;

/** Example: boundedMetric(0.25) preserves fractional latency. */
export const boundedMetric = (value: number): number => (Number.isFinite(value) ? clampFiniteMetric(value) : 0);
