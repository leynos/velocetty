/**
 * @file Measure renderer frames and bytes submitted to each parser.
 * instrument() installs a page-scoped closure and returns the typed handles
 * used by interaction.ts and schedule.ts to attach, inspect and drain its meters.
 */
import type {Page} from 'playwright';
import {registerPaneTerminals, type PaneRegistration} from './observe';

type Meter = {
  peakIdleMs: number;
  pendingParserBytes: number;
  peakParserBytes: number;
  bytesSubmitted: number;
  callbackMs: number[];
};
type PageMeter = Meter & {lastWriteMs: number; frames: number[]};
type RawSnapshot = Readonly<{frames: readonly number[]; meters: readonly Meter[]}>;

export type InstrumentHandle = Readonly<{
  page: Page;
  panes: readonly PaneRegistration[];
  attachPane: (pane: PaneRegistration) => Promise<void>;
  sample: (operation: 'inspect' | 'drain') => Promise<RawSnapshot>;
}>;

/** Example: instrument(page) returns explicit handles for the four registered panes. */
export async function instrument(page: Page): Promise<InstrumentHandle> {
  const panes = await registerPaneTerminals(page);
  if (panes.length !== 4) throw new Error('Expected four registered instrument panes');
  const handle: InstrumentHandle = {
    page,
    panes,
    attachPane: async (pane) => {
      const registeredPane = panes.find(({index}) => index === pane.index);
      if (!registeredPane) throw new Error(`Missing registered pane ${pane.index}`);
      await registeredPane.host.evaluate(attachPageMeter, registeredPane.index === panes[0]?.index);
    },
    sample: async (operation) => {
      const snapshots = await Promise.all(panes.map(({host}) => host.evaluate(samplePageMeter, operation)));
      return {
        frames: snapshots[0]?.frames ?? [],
        meters: snapshots.map(({frames: _frames, ...meter}) => meter)
      };
    }
  };
  for (const pane of panes) await attach(handle, pane);
  return handle;
}

/** Example: attach(handle, handle.panes[0]) meters writes to the registered first terminal. */
export async function attach(handle: InstrumentHandle | null, pane: PaneRegistration) {
  const instrument = requireInstrument(handle);
  await instrument.attachPane(pane);
}

/** Example: readIntervalSnapshot(handle) copies interval values without resetting any counters. */
export async function readIntervalSnapshot(handle: InstrumentHandle | null) {
  const instrument = requireInstrument(handle);
  return summarizeInterval(instrument, await instrument.sample('inspect'));
}

function summarizeInterval(instrument: InstrumentHandle, snapshot: RawSnapshot) {
  if (snapshot.meters.length !== instrument.panes.length) throw new Error('Instrument pane count changed');
  return {
    frames: distribution(snapshot.frames),
    panes: snapshot.meters.map(({pendingParserBytes, peakParserBytes, bytesSubmitted, callbackMs, peakIdleMs}) => ({
      pendingParserBytes,
      peakParserBytes,
      bytesSubmitted,
      peakIdleMs,
      callbackLatencyMs: distribution(callbackMs)
    }))
  };
}

/**
 * Each page evaluation copies and rotates one meter before yielding. Activity
 * during Playwright delivery therefore belongs to the next interval.
 * Example: await drainInterval(handle) closes the current sample.
 */
export async function drainInterval(handle: InstrumentHandle | null) {
  const instrument = requireInstrument(handle);
  return summarizeInterval(instrument, await instrument.sample('drain'));
}

function requireInstrument(handle: InstrumentHandle | null): InstrumentHandle {
  if (!handle) throw new Error('Missing four-pane instrument handle');
  if (handle.panes.length !== 4) {
    throw new Error('Invalid four-pane instrument handle');
  }
  return handle;
}

function attachPageMeter(host: Element, recordsFrames: boolean) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: This optional field is private to this probe and does not change xterm's public API.
  const measuredTerm = term as typeof term & {__fourPaneMeter?: PageMeter};
  if (measuredTerm.__fourPaneMeter) throw new Error('Pane meter already attached');
  const meter: PageMeter = {
    lastWriteMs: performance.now(),
    peakIdleMs: 0,
    pendingParserBytes: 0,
    peakParserBytes: 0,
    bytesSubmitted: 0,
    callbackMs: [],
    frames: []
  };
  measuredTerm.__fourPaneMeter = meter;
  const write = term.write.bind(term);
  const encoder = new TextEncoder();
  term.write = (data, callback) => {
    const size = data instanceof Uint8Array ? data.byteLength : encoder.encode(data).byteLength;
    meter.pendingParserBytes += size;
    meter.peakParserBytes = Math.max(meter.peakParserBytes, meter.pendingParserBytes);
    meter.bytesSubmitted += size;
    const start = performance.now();
    if (size > 0) {
      meter.peakIdleMs = Math.max(meter.peakIdleMs, start - meter.lastWriteMs);
      meter.lastWriteMs = start;
    }
    write(data, () => {
      meter.callbackMs.push(performance.now() - start);
      meter.pendingParserBytes -= size;
      callback?.();
    });
  };
  if (recordsFrames) {
    let last = performance.now();
    function tick(now: number) {
      meter.frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
}

function samplePageMeter(host: Element, operation: 'inspect' | 'drain') {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  // Retain the last write across intervals so a stall spanning a drain is visible.
  const peakIdleMs = Math.max(meter.peakIdleMs, performance.now() - meter.lastWriteMs);
  const snapshot = {...meter, peakIdleMs, callbackMs: [...meter.callbackMs], frames: [...meter.frames]};
  if (operation === 'drain') {
    meter.peakIdleMs = 0;
    meter.callbackMs.length = 0;
    meter.peakParserBytes = meter.pendingParserBytes;
    meter.bytesSubmitted = 0;
    meter.frames.length = 0;
  }
  return snapshot;
}

/** Example: summarize wall-clock observations without counting an empty series as zero latency. */
export function distribution(samples: readonly number[]) {
  if (samples.length === 0) return {count: 0};
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1];
  return {count: samples.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99)};
}
