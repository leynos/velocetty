/** @file Check About diagnostics aggregate capacity waits from active panes. */
import {afterEach, expect, test} from 'bun:test';
import {asRendererUid} from '@shared/types/common';
import type {RendererRuntimeMetrics} from '@shared/types/common';
import {
  getAggregatedRendererRuntimeMetrics,
  resetRendererTracking,
  setRendererRuntimeMetrics,
  unsetRendererType
} from '../../app/utils/renderer-utils';

const emptyLatency = {sampleCount: 0, totalMs: 0, maxMs: 0, lastMs: 0};
const emptyFrameTiming = {...emptyLatency, longFrameCount: 0, longFrameThresholdMs: 16};

function metrics(deferredWebGLRetries: number): RendererRuntimeMetrics {
  return {
    inputKeydownToSend: emptyLatency,
    frameTiming: emptyFrameTiming,
    deferredWebGLRetries,
    reportIntervalMs: 1000,
    updatedAtMs: 1
  };
}

afterEach(resetRendererTracking);

test('About diagnostics sum active panes and drop an unmounted pane', () => {
  const first = asRendererUid('first');
  const second = asRendererUid('second');
  setRendererRuntimeMetrics(first, metrics(2));
  setRendererRuntimeMetrics(second, metrics(3));
  expect(getAggregatedRendererRuntimeMetrics().deferredWebGLRetries).toBe(5);

  unsetRendererType(first);
  expect(getAggregatedRendererRuntimeMetrics().deferredWebGLRetries).toBe(3);
});
