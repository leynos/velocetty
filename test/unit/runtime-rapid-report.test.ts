/**
 * @file Verify pure report assembly for the rapid synchronized PTY replay.
 */
import {describe, expect, test} from 'bun:test';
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

describe('rapid report builder', () => {
  test('assembles exact capture comparison and measured report fields without side effects', () => {
    const workload = rapidTrace();
    const image = Buffer.from('same-capture');
    const report = buildRapidReport({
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
    });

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
});
