/**
 * @file Verify report assembly and trial failure handling for the rapid synchronized PTY replay.
 */
import {describe, expect, test} from 'bun:test';
import {digest} from '../replay/digest';
import path from 'node:path';
import {compareRapidCaptures} from '../runtime-smoke/rapid-observation';
import {runRapidTrial} from '../runtime-smoke/rapid-run';
import {buildRapidReport, type RapidReportRuntime} from '../runtime-smoke/rapid-report';
import {rapidFinalSentinel, rapidTrace} from '../runtime-smoke/rapid-trace';

const parser = {
  lines: [{text: 'REDRAW-31'}, {text: rapidFinalSentinel}],
  cursor: [6, 3],
  columns: 57,
  rows: 16,
  buffer: 'alternate',
  scrollback: 0,
  writes: [{lag: 2}, {lag: 3}],
  frames: [4, 5]
};

function runtime(memoryBytes: number, contexts: number): RapidReportRuntime {
  return {
    versions: {electron: '45.2.1', chrome: '136.0.0.0'},
    display: {scaleFactor: 1},
    viewport: [800, 600],
    memory: [{type: 'Browser', workingSetSize: memoryBytes}],
    mountedWebGLContexts: contexts
  };
}

function trial(): Parameters<typeof buildRapidReport>[0] {
  const workload = rapidTrace();
  const image = Buffer.from('same-capture');
  return {
    mode: 'hidden',
    workload,
    startImageSha256: 'start-digest',
    reference: {state: parser, image},
    observed: {state: parser, image: Buffer.from(image)},
    referenceParser: {
      lines: ['REDRAW-31', rapidFinalSentinel],
      cursor: [6, 3],
      columns: 57,
      rows: 16,
      buffer: 'alternate',
      scrollback: 0
    },
    observedParser: {
      lines: ['REDRAW-31', rapidFinalSentinel],
      cursor: [6, 3],
      columns: 57,
      rows: 16,
      buffer: 'alternate',
      scrollback: 0
    },
    referenceRuntime: runtime(120, 1),
    initialRuntime: runtime(140, 1),
    hiddenRuntime: runtime(150, 1),
    deliveryActivity: {before: false, after: false},
    afterRuntime: runtime(160, 1),
    referenceBounds: {x: 1, y: 2, width: 480, height: 272},
    observedBounds: {x: 1, y: 2, width: 480, height: 272},
    referenceOpacity: '1',
    observedOpacity: '1',
    devicePixelRatio: 1,
    xtermVersion: '6.0.0',
    nodePtyVersion: '1.1.0',
    timings: {
      deliveryStarted: 10,
      writerAcknowledged: 13,
      parserReady: 17,
      restoreStarted: 14,
      captureCompleted: 20
    }
  };
}
const forbidden = () => {
  throw new Error('Unexpected I/O in a pure comparison');
};

describe('rapid report builder', () => {
  test('records the expected sentinel independently of the observed parser lines', () => {
    const input = trial();
    input.observedParser.lines[1] = 'wrong';
    expect(buildRapidReport(input).workload.finalSentinel).toBe(rapidFinalSentinel);
  });
  test('assembles exact capture comparison and measured report fields without side effects', () => {
    const ports = {now: forbidden, artifacts: {writePng: forbidden, writeJson: forbidden}};
    const input = {...trial(), ...ports};
    const report = buildRapidReport(input);
    expect(compareRapidCaptures({...input.reference, ...ports}, {...input.observed, ...ports})).toEqual(
      report.comparison
    );
    expect(report.comparison).toMatchObject({
      parserTextMatch: true,
      cursorMatch: true,
      gridMatch: true,
      bufferMatch: true,
      cellStateMatch: true,
      imageMatch: true
    });
    expect(report.workload).toMatchObject({id: 'rapid-synchronized-redraw-v1', finalSentinel: rapidFinalSentinel});
    expect(report.timingMs).toMatchObject({
      writerAcknowledgement: 3,
      deliveryToParserObservation: 7,
      restoreToParserObservation: 3,
      restoreToCaptureCompletion: 6,
      parserObservationToCaptureCompletion: 3,
      parserWriteCallbacks: [2, 3],
      frameIntervals: [4, 5]
    });
    expect(report.memory.totalWorkingSetKiB).toEqual({beforeScenario: 140, afterScenario: 160});
    expect(report.contexts).toMatchObject({reference: 1, beforeScenario: 1, afterHide: 1, afterScenario: 1});
  });
  test('records null restore durations for a visible trial', () => {
    const input = trial();
    input.mode = 'visible';
    input.timings.restoreStarted = null;
    expect(buildRapidReport(input).timingMs).toMatchObject({
      restoreToParserObservation: null,
      restoreToCaptureCompletion: null
    });
  });
});

test('any failed comparison rejects the recorded trial', async () => {
  const {comparison} = buildRapidReport(trial());
  const failures: [string, unknown][] = [];
  let uninstalled = 0;
  const run = (result: typeof comparison) =>
    runRapidTrial({
      mode: 'hidden',
      destination: 'reports',
      workload: rapidTrace(),
      prepare: async () => async () => {
        uninstalled += 1;
      },
      record: async () => ({comparison: result}),
      artifacts: {
        writeJson: async (target, json) => {
          failures.push([target, JSON.parse(json)]);
        }
      }
    });
  expect(await run(comparison)).toEqual({comparison});
  expect(uninstalled).toBe(1);
  expect(failures).toEqual([]);
  for (const field of [
    'parserTextMatch',
    'cursorMatch',
    'gridMatch',
    'bufferMatch',
    'cellStateMatch',
    'imageMatch'
  ] as const) {
    const before = uninstalled;
    const message = expect.stringContaining(JSON.stringify(field) + ':false');
    await expect(run({...comparison, [field]: false})).rejects.toThrow('Rapid PTY comparison failed');
    expect(uninstalled).toBe(before + 1);
    expect(failures.splice(0)).toEqual([
      [
        path.join('reports', 'rapid-failure.json'),
        expect.objectContaining({
          stage: 'compare',
          mode: 'hidden',
          message
        })
      ]
    ]);
  }
});

test('report retains mismatching observed parser and pixels independently', () => {
  const input = trial();
  const image = Buffer.from('different');
  const lines = [{text: 'stale'}];
  const report = buildRapidReport({
    ...input,
    observed: {image, state: {...parser, lines}},
    observedParser: {...input.observedParser, lines: ['stale']}
  });
  expect(report.comparison).toMatchObject({imageMatch: false, parserTextMatch: false, cellStateMatch: false});
  expect(report.observed.imageSha256).toBe(digest(image));
  expect(report.observed.parser.lines).toEqual(['stale']);
  expect(report.environment).toMatchObject({
    electron: '45.2.1',
    xterm: '6.0.0',
    viewport: [800, 600],
    devicePixelRatio: 1
  });
  expect(report.presentation).toEqual({
    deliveryActivity: {before: false, after: false},
    referenceBounds: input.referenceBounds,
    observedBounds: input.observedBounds,
    referenceOpacity: '1',
    observedOpacity: '1'
  });
});
