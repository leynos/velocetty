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
