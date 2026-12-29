/**
 * @file Separate passive retry commands from read-only retry observations.
 *
 * The installer is self-contained because Playwright serializes it into the
 * page. Its trigger command may mutate renderer state; its read method only
 * reports the state left by that command.
 */
import assert from 'node:assert/strict';
import type {Mounted, Pool} from './pool-mounted';

type PassiveRetryReason =
  | 'observed'
  | 'no-pending-retry'
  | 'pool-not-full'
  | 'retry-policy-unavailable'
  | 'not-eligible';

export type PassiveRetryCommand = Readonly<{
  supported: boolean;
  attempted: boolean;
  rendererMayMutate: true;
  reason: PassiveRetryReason;
  contender: Mounted;
  pool: Pool;
}>;

export type PassiveRetry = Readonly<{
  supported: boolean;
  attempted: boolean;
  attached: boolean;
  member: boolean;
  reason: PassiveRetryReason;
}>;

type RetrySupport = {
  state: NonNullable<Mounted['webglRetryState']>;
  retry: NonNullable<Mounted['retryWebGLRenderer']>;
};

/** Example: install once, trigger the pending retry, then read its outcome. */
export function installPassiveRetry() {
  const reasons = {
    observed: 'observed',
    noPendingRetry: 'no-pending-retry',
    poolNotFull: 'pool-not-full',
    retryUnavailable: 'retry-policy-unavailable',
    notEligible: 'not-eligible'
  } as const;
  const visibilitySyncFailure = 'Visibility sync did not invoke retry';

  function skippedReason(contender: Mounted, state: RetrySupport['state'], pool: Pool): PassiveRetryReason | undefined {
    if (!contender.isPaneVisible() || !contender.canUseWebGLRenderer()) return reasons.notEligible;
    if (!state.pending) return reasons.noPendingRetry;
    if (pool.size < pool.maxContexts) return reasons.poolNotFull;
  }

  function runVisibilityRetry(contender: Mounted, retry: RetrySupport['retry']) {
    const descriptor = Object.getOwnPropertyDescriptor(contender, 'retryWebGLRenderer');
    const observation = {invoked: false};
    contender.retryWebGLRenderer = function (slots) {
      observation.invoked = true;
      return retry.call(this, slots);
    };
    // Restore path: this finally reinstates the descriptor or removes the wrapper.
    // Coverage: pool-retry-intent.test.ts checks the no-op-sync failure path.
    try {
      contender.syncRendererForVisibility();
      if (!observation.invoked) throw new Error(visibilitySyncFailure);
    } finally {
      if (descriptor) Object.defineProperty(contender, 'retryWebGLRenderer', descriptor);
      else Reflect.deleteProperty(contender, 'retryWebGLRenderer');
    }
  }

  function trigger(contender: Mounted, pool: Pool): PassiveRetryCommand {
    const state = contender.webglRetryState;
    const retry = contender.retryWebGLRenderer;
    const result = (attempted: boolean, reason: PassiveRetryReason): PassiveRetryCommand => ({
      supported: Boolean(state && retry),
      attempted,
      rendererMayMutate: true,
      reason,
      contender,
      pool
    });

    if (!state || !retry) return result(false, reasons.retryUnavailable);
    const reason = skippedReason(contender, state, pool);
    if (reason) return result(false, reason);

    runVisibilityRetry(contender, retry);
    return result(true, reasons.observed);
  }

  function read(command: PassiveRetryCommand): PassiveRetry {
    return {
      supported: command.supported,
      attempted: command.attempted,
      attached: Boolean(command.contender.webglAddon),
      member: command.pool.has(command.contender.props.uid),
      reason: command.attempted ? reasons.observed : command.reason
    };
  }

  return {trigger, read};
}

/** Example: reject an attempted retry that attached a renderer or claimed a full-pool slot. */
export function verifyPassiveRetry(passive: PassiveRetry): void {
  if (!passive.attempted) return;
  assert.deepEqual(
    {attached: passive.attached, member: passive.member},
    {attached: false, member: false},
    'Passive retry claimed a slot while capacity was full'
  );
}
