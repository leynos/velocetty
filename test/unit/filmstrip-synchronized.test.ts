/**
 * @file Verify synchronized-filmstrip orchestration through in-memory ports.
 * The runner must preserve capture evidence and reports without using disk or
 * a live Electron process in this unit suite.
 */
import path from 'node:path';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {expectedCheckpoints} from '../replay/filmstrip';
import type {Probe} from '../replay/launch';
import {runScenarios, type RunScenarioPorts} from '../replay/synchronized';

const modes = ['initial', 'resize', 'restored'] as const;
const cycleCaptures = [
  ['endpoint-A', 'STABLE A'],
  ['endpoint-B', 'READY é B'],
  ['endpoint-B', 'READY é B'],
  ['A', 'STABLE A'],
  ['C', ''],
  ['P', 'READY '],
  ['endpoint-B', 'READY é B'],
  ['endpoint-B', 'READY é B'],
  ['A', 'STABLE A'],
  ['A', ''],
  ['A', 'READY '],
  ['endpoint-B', 'READY é B'],
  ['endpoint-B', 'READY é B']
] as const;

type Harness = {
  events: string[];
  pngWrites: Array<{file: string; content: string}>;
  jsonWrites: Array<{file: string; report: unknown}>;
  reported: Array<{mode: string; result: unknown}>;
  captureCount: () => number;
};

function probeFixture(): Probe {
  return z
    .custom<Probe>(() => true)
    .parse({
      destination: '/evidence/run',
      revision: '6.0',
      rounds: 1,
      actual: 'dom',
      build: {
        packaged: false,
        artifact: {kind: 'renderer/bundle.js', path: '/app/renderer/bundle.js', sha256: 'sha'},
        xterm: {generation: '6.0', capabilities: {hasInput: true, hasSynchronizedOutputMode: true}}
      },
      page: {},
      app: {}
    });
}

function expectedFrame({
  index,
  hash,
  text,
  file,
  finalFrameObserved = false
}: {
  index: number;
  hash: string;
  text: string;
  file: string;
  finalFrameObserved?: boolean;
}) {
  return {
    hash,
    text,
    captureStartedAtMs: index * 10,
    captureCompletedAtMs: index * 10 + 1,
    deadlineAtMs: 1100,
    finalFrameObserved,
    file
  };
}

function expectedPngWrites() {
  return modes.flatMap((mode, round) => {
    const prefix = path.join('/evidence/run', `0-${mode}`);
    const captureBase = round * cycleCaptures.length;
    return [
      {file: `${prefix}-reference.png`, content: `png-${captureBase + 1}-endpoint-B`},
      {file: `${prefix}-without-b.png`, content: `png-${captureBase}-endpoint-A`},
      {file: `${prefix}-control-a.png`, content: `png-${captureBase + 3}-A`},
      {file: `${prefix}-control-clear.png`, content: `png-${captureBase + 4}-C`},
      {file: `${prefix}-control-partial.png`, content: `png-${captureBase + 5}-P`},
      {file: `${prefix}-control-b.png`, content: `png-${captureBase + 6}-endpoint-B`},
      {file: `${prefix}-sync-a.png`, content: `png-${captureBase + 8}-A`},
      {file: `${prefix}-sync-clear.png`, content: `png-${captureBase + 9}-A`},
      {file: `${prefix}-sync-partial.png`, content: `png-${captureBase + 10}-A`},
      {file: `${prefix}-sync-b.png`, content: `png-${captureBase + 11}-endpoint-B`}
    ];
  });
}

function expectedInitialJson() {
  return {
    file: path.join('/evidence/run', '0-initial.json'),
    report: {
      actual: 'dom',
      revision: '6.0',
      build: probeFixture().build,
      mode: 'initial',
      endpointHash: 'endpoint-B',
      expected: expectedCheckpoints,
      timebase: {clock: 'performance.now()', epochMs: 42, deadlineMs: 1000},
      control: [
        expectedFrame({index: 3, hash: 'A', text: 'STABLE A', file: '0-initial-control-a.png'}),
        expectedFrame({index: 4, hash: 'C', text: '', file: '0-initial-control-clear.png'}),
        expectedFrame({index: 5, hash: 'P', text: 'READY ', file: '0-initial-control-partial.png'}),
        expectedFrame({
          index: 6,
          hash: 'endpoint-B',
          text: 'READY é B',
          file: '0-initial-control-b.png',
          finalFrameObserved: true
        })
      ],
      controlFinalObservation: {
        stableBeforeDeadline: true,
        firstMatchingCapture: {captureStartedAtMs: 60, captureCompletedAtMs: 61},
        lastCapture: {captureStartedAtMs: 70, captureCompletedAtMs: 71}
      },
      sync: [
        expectedFrame({index: 8, hash: 'A', text: 'STABLE A', file: '0-initial-sync-a.png'}),
        expectedFrame({index: 9, hash: 'A', text: '', file: '0-initial-sync-clear.png'}),
        expectedFrame({index: 10, hash: 'A', text: 'READY ', file: '0-initial-sync-partial.png'}),
        expectedFrame({
          index: 11,
          hash: 'endpoint-B',
          text: 'READY é B',
          file: '0-initial-sync-b.png',
          finalFrameObserved: true
        })
      ],
      syncFinalObservation: {
        stableBeforeDeadline: true,
        firstMatchingCapture: {captureStartedAtMs: 110, captureCompletedAtMs: 111},
        lastCapture: {captureStartedAtMs: 120, captureCompletedAtMs: 121}
      }
    }
  };
}

async function runInMemoryScenario(): Promise<Harness> {
  const events: string[] = [];
  const pngWrites: Harness['pngWrites'] = [];
  const jsonWrites: Harness['jsonWrites'] = [];
  const reported: Harness['reported'] = [];
  const captures = Array.from({length: 3}, () => cycleCaptures).flatMap((cycle, round) =>
    cycle.map(([hash, text], index) => {
      const sequenceIndex = round * cycleCaptures.length + index;
      return {
        hash,
        text,
        png: Buffer.from(`png-${sequenceIndex}-${hash}`),
        captureStartedAtMs: sequenceIndex * 10,
        captureCompletedAtMs: sequenceIndex * 10 + 1
      };
    })
  );
  let captureIndex = 0;
  const ports: RunScenarioPorts = {
    scenario: {
      restoreTab: async () => {
        events.push('restore');
      },
      resize: async (columns) => {
        events.push(`resize:${columns}`);
      },
      settle: async (milliseconds) => {
        events.push(`settle:${milliseconds}`);
      },
      renderer: async () => 'dom',
      terminal: {
        write: async () => {},
        now: () => 100,
        capture: async () => {
          const frame = captures.at(captureIndex);
          if (!frame) throw new Error(`Unexpected capture ${captureIndex}`);
          captureIndex += 1;
          return frame;
        }
      }
    },
    evidence: {
      writePng: async (file, content) => {
        pngWrites.push({file, content: content.toString()});
        events.push(`png:${file}`);
      },
      writeJson: async (file, report) => {
        jsonWrites.push({file, report});
        events.push(`json:${file}`);
      },
      report: (mode, result) => {
        reported.push({mode, result});
        events.push(`report:${mode}`);
      }
    }
  };
  await runScenarios(probeFixture(), {now: () => 100, timeOrigin: 42}, ports);
  return {events, pngWrites, jsonWrites, reported, captureCount: () => captureIndex};
}

test('runScenarios preserves every PNG name and buffer through its writer port', async () => {
  const harness = await runInMemoryScenario();
  expect(harness.pngWrites).toEqual(expectedPngWrites());
  expect(harness.captureCount()).toBe(39);
});

test('runScenarios emits the complete JSON payload through its writer port', async () => {
  const harness = await runInMemoryScenario();
  expect(harness.jsonWrites).toHaveLength(3);
  expect(harness.jsonWrites[0]).toEqual(expectedInitialJson());
});

test('runScenarios writes each report before calling the comparison reporter', async () => {
  const harness = await runInMemoryScenario();
  expect(harness.events.filter((event) => event.startsWith('json:') || event.startsWith('report:'))).toEqual(
    modes.flatMap((mode) => [`json:${path.join('/evidence/run', `0-${mode}.json`)}`, `report:${mode}`])
  );
  expect(harness.reported).toEqual(
    modes.map((mode) => ({
      mode,
      result: {
        exposed: false,
        intermediate: false,
        captureCompletedBeforeDeadline: true,
        finalFrameObserved: true
      }
    }))
  );
});
