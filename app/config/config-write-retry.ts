/**
 * @file Retry policy and reporting for the single config writer.
 *
 * The writer's critical section survives a transient file-system refusal by
 * re-running the whole attempt. This module owns what a failure means, when
 * another attempt is allowed, and the bounded counters and lines a retry and a
 * final failure emit, so the critical section itself reads as one decision per
 * attempt.
 */
import type {ConfigMetrics} from './config-metrics';
import {boundedErrorCode, describeError, errorCode} from '../utils/error-code';
import {classifyFileRefusal, decideRetry, type RetryPolicy} from './transient-retry-policy';

/** Three whole edit attempts, with asynchronous 50 ms then 100 ms gaps. */
const CONFIG_RETRY_POLICY: RetryPolicy = {maxAttempts: 3, gapMs: 50, schedule: 'linear'};
export const MAX_ATTEMPTS = CONFIG_RETRY_POLICY.maxAttempts;

/** One failure's terminal or retry decision for the config writer. */
export type WriteFailureKind =
  | {readonly kind: 'missing'}
  | {readonly kind: 'failed'}
  | {readonly kind: 'retry'; readonly nextAttempt: number; readonly waitMs: number};

/**
 * Classifies one failed whole-edit attempt, preserving ENOENT's refusal.
 *
 * @example
 * classifyWriteFailure({code: 'EBUSY'}, 1); // {kind: 'retry', nextAttempt: 2, waitMs: 50}
 */
export const classifyWriteFailure = (error: unknown, attempt: number): WriteFailureKind => {
  const refusal = classifyFileRefusal(errorCode(error));
  if (refusal === 'missing') return {kind: 'missing'};
  const decision = decideRetry(refusal, attempt, CONFIG_RETRY_POLICY);
  return decision.kind === 'retry' ? decision : {kind: 'failed'};
};

/** The parts of the writer's dependencies a retry reports and waits through. */
export type RetryReporter = {
  readonly reporting: {
    readonly metrics?: Pick<ConfigMetrics, 'increment'>;
    readonly log: (message: string) => void;
  };
  readonly ports: {
    readonly sleep: (milliseconds: number) => Promise<void>;
  };
};

/**
 * Counts one retried attempt, logs its bounded line, and waits its backoff.
 *
 * @param dependencies - The writer's counters, line sink, and clock.
 * @param error - The failure that will be retried.
 * @param attempt - The one-based number of the attempt that just failed.
 * @param waitMs - The delay selected by the shared retry decision.
 */
export const recordRetry = async (
  dependencies: RetryReporter,
  error: unknown,
  attempt: number,
  waitMs: number
): Promise<void> => {
  dependencies.reporting.metrics?.increment('settingsWriteRetries');
  // Only the errno and the attempt number: a key, a path, and the text are user data.
  dependencies.reporting.log(`config writer retry attempt=${attempt} code=${boundedErrorCode(error) ?? 'unknown'}`);
  await dependencies.ports.sleep(waitMs);
};

/**
 * Logs the bounded failure that ended the write.
 *
 * @param dependencies - The writer's line sink.
 * @param error - The failure that ended the write.
 */
export const recordFailure = (dependencies: Pick<RetryReporter, 'reporting'>, error: unknown): void => {
  dependencies.reporting.log(`config writer failed: ${JSON.stringify(describeError(error))}`);
};
