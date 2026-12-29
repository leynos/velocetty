/**
 * @file Measure renderer frames and bytes submitted to each parser.
 * installPaneMeters() installs a page-scoped closure and returns the typed handles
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
type PageMeter = Meter & {
  dispose: () => void;
  frame?: number;
  epoch: number;
  readyAt: number;
  lastWriteMs: number;
  frames: number[];
};
type RawSnapshot = Readonly<{frames: readonly number[]; meters: readonly Meter[]}>;
type PageSnapshot = Readonly<{frames: readonly number[]} & Meter>;

export type InstrumentHandle = Readonly<{
  page: Page;
  panes: readonly PaneRegistration[];
  attachPane: (pane: PaneRegistration) => Promise<void>;
  inspect: () => Promise<RawSnapshot>;
  drain: () => Promise<RawSnapshot>;
  dispose: () => Promise<void>;
  startMeasuring: () => Promise<void>;
}>;

function combinePageSnapshots(snapshots: readonly PageSnapshot[]): RawSnapshot {
  return {
    frames: snapshots.at(0)?.frames ?? [],
    meters: snapshots.map(({frames: _frames, ...meter}) => meter)
  };
}

async function inspectPageMeters(panes: readonly PaneRegistration[]) {
  const snapshots = await Promise.all(panes.map(({host}) => host.evaluate(inspectPageMeter)));
  return combinePageSnapshots(snapshots);
}

async function drainPageMeters(panes: readonly PaneRegistration[]) {
  const snapshots = await Promise.all(panes.map(({host}) => host.evaluate(drainPageMeter)));
  return combinePageSnapshots(snapshots);
}

async function beginPageMeters(panes: readonly PaneRegistration[]) {
  await Promise.all(panes.map(({host}) => host.evaluate(beginPageMeter)));
}

async function attachRegisteredPane(panes: readonly PaneRegistration[], pane: PaneRegistration) {
  const registeredPane = panes.find(({index}) => index === pane.index);
  if (!registeredPane) throw new Error(`Missing registered pane ${pane.index}`);
  await registeredPane.host.evaluate(attachPageMeter);
  if (registeredPane.index === panes[0]?.index) {
    try {
      await registeredPane.host.evaluate(recordFrames);
    } catch (error) {
      await registeredPane.host.evaluate(detachPageMeter);
      throw error;
    }
  }
}

/** Example: installPaneMeters(page) returns explicit handles for the four registered panes. */
export async function installPaneMeters(page: Page): Promise<InstrumentHandle> {
  const panes = await registerPaneTerminals(page);
  if (panes.length !== 4) throw new Error('Expected four registered instrument panes');
  const attached: PaneRegistration[] = [];
  const handle: InstrumentHandle = {
    page,
    panes,
    attachPane: (pane) => attachRegisteredPane(panes, pane),
    inspect: () => inspectPageMeters(panes),
    drain: () => drainPageMeters(panes),
    dispose: async () => {
      await Promise.all(attached.map(({host}) => host.evaluate(detachPageMeter)));
    },
    startMeasuring: async () => {
      await beginPageMeters(panes);
    }
  };
  try {
    for (const pane of panes) {
      await attach(handle, pane);
      attached.push(pane);
    }
  } catch (error) {
    await handle.dispose();
    throw error;
  }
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
  return summarizeInterval(instrument, await instrument.inspect());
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
  return summarizeInterval(instrument, await instrument.drain());
}

function requireInstrument(handle: InstrumentHandle | null): InstrumentHandle {
  if (!handle) throw new Error('Missing four-pane instrument handle');
  if (handle.panes.length !== 4) {
    throw new Error('Invalid four-pane instrument handle');
  }
  return handle;
}

function detachPageMeter(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: only this probe owns the optional meter on the mounted terminal.
  (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter?.dispose();
}

function attachPageMeter(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: This optional field is private to this probe and does not change xterm's public API.
  const measuredTerm = term as typeof term & {__fourPaneMeter?: PageMeter};
  if (measuredTerm.__fourPaneMeter) throw new Error('Pane meter already attached');
  const original = term.write;
  const meter: PageMeter = {
    dispose: () => {
      if (meter.frame !== undefined) cancelAnimationFrame(meter.frame);
      term.write = original;
      delete measuredTerm.__fourPaneMeter;
    },
    epoch: 0,
    readyAt: performance.now(),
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
    const epoch = meter.epoch;
    const start = performance.now();
    if (size > 0) {
      meter.peakIdleMs = Math.max(meter.peakIdleMs, start - meter.lastWriteMs);
      meter.lastWriteMs = start;
    }
    write(data, () => {
      if (meter.epoch === epoch) meter.callbackMs.push(performance.now() - start);
      meter.pendingParserBytes -= size;
      callback?.();
    });
  };
}

// Playwright serializes each page callback separately, so resolve the meter in the renderer.
function recordFrames(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: the caller awaits attachPageMeter on this host before recording frames.
  const meter = (term as typeof term & {__fourPaneMeter: PageMeter}).__fourPaneMeter;
  let last = performance.now();
  function tick(now: number) {
    if (last >= meter.readyAt) meter.frames.push(now - last);
    last = now;
    meter.frame = requestAnimationFrame(tick);
  }
  meter.frame = requestAnimationFrame(tick);
}

// Playwright serializes each callback. Keep the page-side readers self-contained.
function inspectPageMeter(host: Element): PageSnapshot {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  const now = performance.now();
  const peakIdleMs = Math.max(meter.peakIdleMs, now - meter.lastWriteMs);
  return {
    frames: [...meter.frames],
    peakIdleMs,
    pendingParserBytes: meter.pendingParserBytes,
    peakParserBytes: meter.peakParserBytes,
    bytesSubmitted: meter.bytesSubmitted,
    callbackMs: [...meter.callbackMs]
  };
}

function drainPageMeter(host: Element): PageSnapshot {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  const now = performance.now();
  const snapshot: PageSnapshot = {
    frames: [...meter.frames],
    peakIdleMs: Math.max(meter.peakIdleMs, now - meter.lastWriteMs),
    pendingParserBytes: meter.pendingParserBytes,
    peakParserBytes: meter.peakParserBytes,
    bytesSubmitted: meter.bytesSubmitted,
    callbackMs: [...meter.callbackMs]
  };
  meter.peakIdleMs = 0;
  meter.callbackMs.length = 0;
  meter.peakParserBytes = meter.pendingParserBytes;
  meter.bytesSubmitted = 0;
  meter.frames.length = 0;
  return snapshot;
}

function beginPageMeter(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  // Pre-readiness callbacks still release pending bytes, but do not contribute latency.
  meter.epoch += 1;
  meter.readyAt = performance.now();
  meter.lastWriteMs = meter.readyAt;
  meter.peakIdleMs = 0;
  meter.callbackMs.length = 0;
  meter.peakParserBytes = meter.pendingParserBytes;
  meter.bytesSubmitted = 0;
  meter.frames.length = 0;
}

/** Example: summarize wall-clock observations without counting an empty series as zero latency. */
export function distribution(samples: readonly number[]) {
  if (samples.length === 0) return {count: 0};
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1];
  return {count: samples.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99)};
}
