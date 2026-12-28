/**
 * @file Assemble a rapid replay report from completed observations.
 * The builder is pure so report fields can be checked without starting Electron.
 */
import {digest} from '../replay/digest';
import {rapidComparisonMatches, compareRapidCaptures, type RapidCapture} from './rapid-observation';
import type {RapidMode} from './rapid-arguments';
import type {RapidParserState} from './rapid-trace';

export type RapidReportRuntime = {
  versions: {electron: string; chrome: string};
  display: unknown;
  viewport: readonly number[] | null;
  memory: readonly {type: string; workingSetSize: number}[];
  mountedWebGLContexts: number;
};

type MeasuredParserState = RapidParserState & {
  writes: readonly {lag: number}[];
  frames: readonly number[];
};

type Bounds = {x: number; y: number; width: number; height: number};
type ParserReport = ReturnType<typeof normalizeParserState>;

function normalizeParserState(state: RapidParserState) {
  return {
    lines: state.lines.map(({text}) => text.trimEnd()),
    cursor: [...state.cursor],
    columns: state.columns,
    rows: state.rows,
    buffer: state.buffer,
    scrollback: state.scrollback
  };
}

type RapidReportInput = {
  mode: RapidMode;
  workload: {bytes: Uint8Array; sha256: string; redrawCount: number};
  startImageSha256: string;
  reference: RapidCapture<MeasuredParserState>;
  observed: RapidCapture<MeasuredParserState>;
  referenceParser: ParserReport;
  observedParser: ParserReport;
  referenceRuntime: RapidReportRuntime;
  initialRuntime: RapidReportRuntime;
  hiddenRuntime: RapidReportRuntime;
  afterRuntime: RapidReportRuntime;
  referenceBounds: Bounds;
  observedBounds: Bounds;
  referenceOpacity: string;
  observedOpacity: string;
  devicePixelRatio: number;
  xtermVersion: string;
  nodePtyVersion: string;
  timings: {
    deliveryStarted: number;
    writerAcknowledged: number;
    parserReady: number;
    restoreStarted: number | null;
    captureCompleted: number;
  };
};

function totalWorkingSet(memory: RapidReportRuntime['memory']) {
  return memory.reduce((total, process) => total + process.workingSetSize, 0);
}

function reportWorkload(workload: RapidReportInput['workload'], parser: ParserReport) {
  return {
    id: 'rapid-synchronized-redraw-v1',
    bytes: workload.bytes.length,
    sha256: workload.sha256,
    redraws: workload.redrawCount,
    finalSentinel: parser.lines[1]
  };
}

function reportEnvironment(input: RapidReportInput) {
  return {
    electron: input.referenceRuntime.versions.electron,
    chromium: input.referenceRuntime.versions.chrome,
    xterm: input.xtermVersion,
    nodePty: input.nodePtyVersion,
    display: input.referenceRuntime.display,
    viewport: input.referenceRuntime.viewport,
    devicePixelRatio: input.devicePixelRatio
  };
}

function reportTiming(input: RapidReportInput) {
  const {timings, observed} = input;
  const restoreDuration = (end: number) => (timings.restoreStarted === null ? null : end - timings.restoreStarted);
  return {
    writerAcknowledgement: timings.writerAcknowledged - timings.deliveryStarted,
    deliveryToParserObservation: timings.parserReady - timings.deliveryStarted,
    restoreToParserObservation: restoreDuration(timings.parserReady),
    restoreToCaptureCompletion: restoreDuration(timings.captureCompleted),
    parserObservationToCaptureCompletion: timings.captureCompleted - timings.parserReady,
    parserWriteCallbacks: observed.state.writes.map(({lag}) => lag),
    frameIntervals: observed.state.frames
  };
}

function reportMemory(input: RapidReportInput) {
  const beforeScenario = input.initialRuntime.memory;
  const afterScenario = input.afterRuntime.memory;
  return {
    beforeScenario,
    afterScenario,
    totalWorkingSetKiB: {
      beforeScenario: totalWorkingSet(beforeScenario),
      afterScenario: totalWorkingSet(afterScenario)
    }
  };
}

function reportContexts(input: RapidReportInput) {
  return {
    reference: input.referenceRuntime.mountedWebGLContexts,
    beforeScenario: input.initialRuntime.mountedWebGLContexts,
    afterHide: input.hiddenRuntime.mountedWebGLContexts,
    afterScenario: input.afterRuntime.mountedWebGLContexts
  };
}

/** Example: buildRapidReport combines observed timings without reading clocks or files. */
export function buildRapidReport(input: RapidReportInput) {
  const {mode, startImageSha256, reference, observed, referenceParser, observedParser} = input;
  return {
    schemaVersion: 2,
    startImageSha256,
    mode,
    workload: reportWorkload(input.workload, observedParser),
    environment: reportEnvironment(input),
    reference: {surfaceMode: mode, parser: referenceParser, imageSha256: digest(reference.image)},
    observed: {parser: observedParser, imageSha256: digest(observed.image)},
    comparison: compareRapidCaptures(reference, observed),
    presentation: {
      referenceBounds: input.referenceBounds,
      observedBounds: input.observedBounds,
      referenceOpacity: input.referenceOpacity,
      observedOpacity: input.observedOpacity
    },
    timingMs: reportTiming(input),
    memory: reportMemory(input),
    contexts: reportContexts(input)
  };
}

/** Example: requireRapidMatch(report.comparison) rejects even a single differing field. */
export function requireRapidMatch(comparison: ReturnType<typeof compareRapidCaptures>) {
  if (!rapidComparisonMatches(comparison)) {
    throw new Error(`Rapid PTY comparison failed: ${JSON.stringify(comparison)}`);
  }
}
