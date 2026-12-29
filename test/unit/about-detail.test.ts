/** @file Pin the About dialog's stable renderer diagnostic text. */
import {expect, test} from 'bun:test';
import {formatAboutDetail} from '../../app/menus/about-detail';

test('About detail includes active deferred retries and stable diagnostic fields', () => {
  const detail = formatAboutDetail({
    renderers: 'DOM (2), WebGL',
    webGLContextCounts: {current: 1, peak: 2},
    deferredWebGLRetries: 3,
    fallbackTotal: 1,
    fallbackReasons: 'context-loss',
    rendererRuntimeMetrics: {
      inputKeydownToSend: {sampleCount: 0, totalMs: 0, maxMs: 0, lastMs: 0},
      frameTiming: {sampleCount: 0, totalMs: 0, maxMs: 0, lastMs: 0, longFrameCount: 0, longFrameThresholdMs: 16},
      deferredWebGLRetries: 3,
      updatedAtMs: 0,
      reportIntervalMs: 1000
    },
    inputSendToWriteLatency: {sampleCount: 0, totalMs: 0, maxMs: 0, lastMs: 0},
    batchingThresholdMetrics: {durationMs: 8, maxBytes: 4096, maxKilobytes: 4, parity: true},
    pluginList: 'none'
  });
  expect(detail).toContain('Deferred WebGL retries: 3');
  expect(detail).toMatchSnapshot();
});
