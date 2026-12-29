/** @file Per-session output policy and lifecycle. */
import {describe, expect, test} from 'bun:test';

import {SessionOutputChannel} from '../../../app/session-output-channel';
import {OUTPUT_HIGH_WATER_BYTES} from '../../../app/session-output-flow';
import type {OutputFlowTransition} from '../../../app/session-output-flow';

describe('SessionOutputChannel', () => {
  test('tracks numeric output, reapplies pause, and flushes before a fixed restore barrier', () => {
    const actions: string[] = [];
    const transitions: OutputFlowTransition[] = [];
    const channel = new SessionOutputChannel({
      setPaused: (paused) => actions.push(paused ? 'pause' : 'resume'),
      flush: () => actions.push('flush'),
      emitBarrier: (token, bytes) => actions.push(`barrier:${token}:${bytes}`),
      reportTransition: (transition) => transitions.push(transition)
    });
    expect(channel.recordProduced(OUTPUT_HIGH_WATER_BYTES)).toEqual({
      kind: 'accepted',
      total: OUTPUT_HIGH_WATER_BYTES
    });
    expect(actions).toEqual(['pause']);

    channel.reapplyPause();
    expect(channel.restore(7)).toBe(true);
    expect(actions).toEqual(['pause', 'pause', 'flush', `barrier:7:${OUTPUT_HIGH_WATER_BYTES}`]);

    expect(channel.acknowledge(OUTPUT_HIGH_WATER_BYTES)).toBe(true);
    channel.close();
    expect(channel.recordProduced(100)).toEqual({kind: 'refused', reason: 'closed', total: OUTPUT_HIGH_WATER_BYTES});
    expect(channel.acknowledge(OUTPUT_HIGH_WATER_BYTES + 1)).toBe(false);
    expect(channel.restore(8)).toBe(false);
    expect(actions).toEqual(['pause', 'pause', 'flush', `barrier:7:${OUTPUT_HIGH_WATER_BYTES}`, 'resume']);
    expect(transitions).toEqual(['paused', 'reapplied', 'resumed']);
  });
});
