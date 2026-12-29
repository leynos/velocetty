/** @file Format the About dialog's stable renderer diagnostics from explicit inputs. */
import type {RuntimeLatencyMetrics} from '@shared/types/common';
import type {
  getAggregatedInputSendToWriteLatencyMetrics,
  getAggregatedRendererRuntimeMetrics,
  getPtyBatchingThresholdMetrics,
  getRendererWebGLContextCounts
} from '../utils/renderer-utils';

type AboutDetailInput = Readonly<{
  renderers: string;
  webGLContextCounts: ReturnType<typeof getRendererWebGLContextCounts>;
  deferredWebGLRetries: number;
  fallbackTotal: number;
  fallbackReasons: string;
  rendererRuntimeMetrics: ReturnType<typeof getAggregatedRendererRuntimeMetrics>;
  inputSendToWriteLatency: ReturnType<typeof getAggregatedInputSendToWriteLatencyMetrics>;
  batchingThresholdMetrics: ReturnType<typeof getPtyBatchingThresholdMetrics>;
  pluginList: string | string[];
}>;

const formatAverageMs = (totalMs: number, sampleCount: number) =>
  sampleCount > 0 ? (totalMs / sampleCount).toFixed(2) : 'n/a';
const formatLatencySummary = (metrics: RuntimeLatencyMetrics) => {
  if (metrics.sampleCount === 0) return 'no samples';
  return `avg ${formatAverageMs(metrics.totalMs, metrics.sampleCount)}ms, max ${metrics.maxMs.toFixed(
    2
  )}ms, last ${metrics.lastMs.toFixed(2)}ms (n=${metrics.sampleCount})`;
};

/** Example: an About dialog shows the count of deferred WebGL retries. */
export function formatAboutDetail(input: AboutDetailInput) {
  const {
    renderers,
    webGLContextCounts,
    deferredWebGLRetries,
    fallbackTotal,
    fallbackReasons,
    rendererRuntimeMetrics,
    inputSendToWriteLatency,
    batchingThresholdMetrics,
    pluginList
  } = input;
  return (
    `Renderers: ${renderers}\n` +
    `WebGL contexts: current ${webGLContextCounts.current}, peak ${webGLContextCounts.peak}\n` +
    `Deferred WebGL retries: ${deferredWebGLRetries}\n` +
    `Renderer fallbacks: total ${fallbackTotal}; reasons: ${fallbackReasons || 'none'}\n` +
    `Input latency: keydown->send ${formatLatencySummary(rendererRuntimeMetrics.inputKeydownToSend)}; send->write ${formatLatencySummary(inputSendToWriteLatency)}\n` +
    `Frame timing: avg ${formatAverageMs(rendererRuntimeMetrics.frameTiming.totalMs, rendererRuntimeMetrics.frameTiming.sampleCount)}ms, max ${rendererRuntimeMetrics.frameTiming.maxMs.toFixed(2)}ms, long frames ${rendererRuntimeMetrics.frameTiming.longFrameCount} (> ${rendererRuntimeMetrics.frameTiming.longFrameThresholdMs}ms, n=${rendererRuntimeMetrics.frameTiming.sampleCount})\n` +
    `PTY batching thresholds: ${batchingThresholdMetrics.durationMs}ms / ${batchingThresholdMetrics.maxKilobytes}KB (${batchingThresholdMetrics.maxBytes} bytes); parity ${batchingThresholdMetrics.parity ? 'ok' : 'mismatch'}\n` +
    `Plugins: ${pluginList}\n\n` +
    'Created by Guillermo Rauch\nCopyright © 2022 Vercel, Inc.'
  );
}
