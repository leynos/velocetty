/**
 * @file Measure renderer frames and bytes submitted to each parser.
 * instrument() installs a page-scoped closure and returns the typed handles
 * used by interaction.ts and schedule.ts to attach, read and reset its meters.
 */
import type {Page} from 'playwright';
import {registerPaneTerminals, type PaneRegistration} from './observe';

type Meter = {pendingParserBytes: number; peakParserBytes: number; bytesSubmitted: number; callbackMs: number[]};
type PageMeter = Meter & {frames: number[]};
type RawSnapshot = Readonly<{frames: readonly number[]; meters: readonly Meter[]}>;

export type InstrumentHandle = Readonly<{
  page: Page;
  panes: readonly PaneRegistration[];
  attachPane: (pane: PaneRegistration) => Promise<void>;
  read: () => Promise<RawSnapshot>;
  reset: () => Promise<void>;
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
    read: async () => {
      const snapshots = await Promise.all(panes.map(({host}) => host.evaluate(readPageMeter)));
      return {
        frames: snapshots[0]?.frames ?? [],
        meters: snapshots.map(({frames: _frames, ...meter}) => meter)
      };
    },
    reset: async () => {
      await Promise.all(panes.map(({host}, index) => host.evaluate(resetPageMeter, index === 0)));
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
  const snapshot = await instrument.read();
  if (snapshot.meters.length !== instrument.panes.length) throw new Error('Instrument pane count changed');
  return {
    frames: distribution(snapshot.frames),
    panes: snapshot.meters.map(({pendingParserBytes, peakParserBytes, bytesSubmitted, callbackMs}) => ({
      pendingParserBytes,
      peakParserBytes,
      bytesSubmitted,
      callbackLatencyMs: distribution(callbackMs)
    }))
  };
}

/** Example: resetIntervalSnapshot(handle) clears only the interval values already read. */
export async function resetIntervalSnapshot(handle: InstrumentHandle | null) {
  const instrument = requireInstrument(handle);
  await instrument.reset();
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
  const meter: PageMeter = {pendingParserBytes: 0, peakParserBytes: 0, bytesSubmitted: 0, callbackMs: [], frames: []};
  measuredTerm.__fourPaneMeter = meter;
  const write = term.write.bind(term);
  const encoder = new TextEncoder();
  term.write = (data, callback) => {
    const size = data instanceof Uint8Array ? data.byteLength : encoder.encode(data).byteLength;
    meter.pendingParserBytes += size;
    meter.peakParserBytes = Math.max(meter.peakParserBytes, meter.pendingParserBytes);
    meter.bytesSubmitted += size;
    const start = performance.now();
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

function readPageMeter(host: Element) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  return {...meter, callbackMs: [...meter.callbackMs], frames: [...meter.frames]};
}

function resetPageMeter(host: Element, clearsFrames: boolean) {
  const {term} = globalThis.fourPaneMount(host);
  // SAFETY: attachPageMeter installs this field before the instrument handle is returned.
  const meter = (term as typeof term & {__fourPaneMeter?: PageMeter}).__fourPaneMeter;
  if (!meter) throw new Error('Pane meter is not attached');
  meter.callbackMs.length = 0;
  meter.peakParserBytes = meter.pendingParserBytes;
  meter.bytesSubmitted = 0;
  if (clearsFrames) meter.frames.length = 0;
}

/** Example: summarize wall-clock observations without counting an empty series as zero latency. */
export function distribution(samples: readonly number[]) {
  if (samples.length === 0) return {count: 0};
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1];
  return {count: samples.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99)};
}
