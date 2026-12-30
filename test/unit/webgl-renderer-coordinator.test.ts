/** @file Pin read-only pool access and explicit reconfiguration with injected collaborators. */
import {expect, test} from 'bun:test';
import {WebGLCapacityWaitQueue, WebGLRendererPoolCoordinator} from '../../lib/utils/webgl-renderer-pool';
import {decideWebGLRetry, WebGLRetryState} from '../../lib/utils/webgl-retry-state';

test('reading a pool never wakes waiters or changes its capacity', () => {
  const events: string[] = [];
  const logger = {
    info(operation: string) {
      events.push(operation);
    },
    warn() {
      events.push('warning');
    }
  };
  const coordinator = new WebGLRendererPoolCoordinator(1, new WebGLCapacityWaitQueue(), logger);
  const pool = coordinator.pool;
  coordinator.acquire(pool, 'owner', () => events.push('evicted'));
  coordinator.wait(pool, 'waiting', () => events.push('woken'));
  events.length = 0;

  expect(coordinator.pool).toBe(pool);
  expect(coordinator.pool.maxContexts).toBe(1);
  expect(events).toEqual([]);

  coordinator.reconfigure(2);
  expect(coordinator.pool).not.toBe(pool);
  expect(coordinator.pool.maxContexts).toBe(2);
  expect(events).toEqual(['warning', 'woken', 'webgl-retry-woken', 'evicted']);
});

test('a capacity increase schedules every live waiter against the replacement pool', () => {
  const coordinator = new WebGLRendererPoolCoordinator(1, new WebGLCapacityWaitQueue(), {
    info() {},
    warn() {}
  });
  const original = coordinator.pool;
  const pending: string[] = [];
  const evicted: string[] = [];
  const acquire = (id: string) => coordinator.acquire(coordinator.pool, id, () => evicted.push(id));
  acquire('owner');
  for (const id of ['left', 'right']) coordinator.wait(original, id, () => pending.push(id));
  expect(pending).toEqual([]);

  const expanded = coordinator.reconfigure(3);
  expect(pending.toSorted()).toEqual(['left', 'right']);
  expect(evicted).toEqual(['owner']);
  // Retry callbacks schedule work after the old owner's context is released.
  acquire('owner');
  for (const id of pending) acquire(id);
  expect(expanded.size).toBe(3);
  expect(expanded.has('left')).toBe(true);
  expect(expanded.has('right')).toBe(true);
  expect(evicted).toEqual(['owner']);
});

test('the first configured capacity applies without a runtime-change warning', () => {
  const warnings: string[] = [];
  const coordinator = new WebGLRendererPoolCoordinator(16, new WebGLCapacityWaitQueue(), {
    info() {},
    warn(message) {
      warnings.push(message);
    }
  });
  expect(coordinator.reconfigure(2).maxContexts).toBe(2);
  expect(warnings).toEqual([]);
});

test('retry intent survives cooldown decay and counts only new waits', () => {
  const state = new WebGLRetryState();
  state.onFailure();
  expect(decideWebGLRetry({pending: state.pending, poolSize: 1, poolMax: 1})).toBe('wait');
  state.onWait(true);
  state.onWait(false);
  expect(state.deferredCount).toBe(1);
  expect(decideWebGLRetry({pending: state.pending, poolSize: 0, poolMax: 1})).toBe('attach');
  state.onAttach();
  expect(state.pending).toBe(false);
  state.onIneligible(false);
  expect(state.pending).toBe(false);
});
