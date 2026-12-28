/**
 * @file Verify the recovery driver retains measured evidence before its verdict.
 * A stale restored picture must fail through the production verdict after the report writer receives it.
 */
import {expect, test} from 'bun:test';
import {readFile} from 'node:fs/promises';
import type {ElectronApplication, Page} from 'playwright';
import {recovery} from '../replay/recovery';
import type {recoveryEvidence} from '../replay/recovery-evidence';
import {createRecoveryObserver} from '../replay/recovery-observer';
import {buildRecoveryReport} from '../replay/recovery-report';
import {verifyRecoveryVerdict} from '../replay/recovery-verdict';
import type {snapshot} from '../replay/probe';
import type {PtyFiles} from '../replay/pty-files';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';

type RecoveryPorts = NonNullable<Parameters<typeof recovery>[1]>;
type Input = Parameters<typeof recovery>[0];
type State = Awaited<ReturnType<typeof snapshot>>;
type Frame = Awaited<ReturnType<RecoveryPorts['scenario']['reference']>>;
type Scenario = Awaited<ReturnType<RecoveryPorts['scenario']['drive']>>;
type Journal = ReturnType<typeof recoveryEvidence>;

function makeState(trace: Buffer): State {
  return {
    writes: [{data: trace.toString('utf8'), lag: 0}],
    lines: [{wrapped: false, text: manifest.finalSentinel, cells: []}],
    cursor: [0, 0],
    columns: manifest.geometry.columns,
    rows: manifest.geometry.rows,
    buffer: 'normal',
    scrollback: 0,
    frames: [],
    font: 'fixture',
    scale: 1
  };
}

function makeFrame(trace: Buffer, picture: string): Frame {
  return {
    image: Buffer.from(picture),
    state: makeState(trace),
    signature: {cells: 'same-cells', picture}
  };
}

function makeScenario(trace: Buffer, recovered: Frame): Scenario {
  const schedule = {
    shellLocale: {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'},
    requested: [],
    emitted: []
  };
  return {
    pairs: [{mounted: 1, reported: 1, unownedWebGL: 0}],
    settledLatency: 12,
    contexts: 1,
    panes: 1,
    pressure: {schedule, counts: [1], peak: 1, observations: 1},
    before: makeState(trace),
    frames: [{image: recovered.image, hash: 'stale-picture', elapsed: 12}],
    recovered,
    restoreCounts: [1],
    restoreObservations: 1,
    sampledPeak: 1,
    restoredContexts: 1,
    // SAFETY: The verdict reads only context counts and the fallback journal from browser metadata.
    environment: {fallbacks: {}, contexts: {current: 1, peak: 1}, unownedWebGL: 0} as Scenario['environment']
  };
}

function makeJournal(events: string[], retainedReports: unknown[]): Journal {
  return {
    stage: async (name) => {
      events.push(`stage:${name}`);
    },
    sample: async () => {},
    image: async () => {},
    report: async (report) => {
      events.push('report');
      retainedReports.push(report);
    }
  };
}

function makePtyFiles(): PtyFiles {
  return {
    copyFile: async () => {},
    symlink: async () => {},
    writeFile: async () => {},
    readText: async () => '',
    exists: async () => false,
    executablePath: 'bun'
  };
}

function makeInput(trace: Buffer): Input {
  return {
    // SAFETY: The injected ports below never call the browser application.
    app: {} as ElectronApplication,
    // SAFETY: The injected ports below never call the browser page.
    page: {} as Page,
    home: '/unused',
    mode: 'hidden',
    trace,
    destination: '/unused',
    now: () => 12,
    rendererUtilsPath: '/unused',
    lang: 'C.UTF-8',
    ptyFiles: makePtyFiles()
  };
}

function unexpected(): never {
  throw new Error('Unexpected browser operation in a recorded scenario');
}

function makePorts(scenario: Scenario, reference: Frame, journal: Journal, events: string[]): RecoveryPorts {
  return {
    evidence: {
      createJournal: () => journal,
      retain: async (_destination, _mode, run) =>
        run({initial: () => {}, delivery: () => {}, restore: () => {}, pair: () => {}}),
      createObserver: createRecoveryObserver
    },
    scenario: {
      browser: {
        surface: {hide: unexpected, visiblePaneCount: unexpected, nextFrame: unexpected},
        terminal: {
          snapshot: unexpected,
          deliverSchedule: unexpected,
          waitForParser: unexpected,
          resetProbe: unexpected,
          sampleRestoreFrames: unexpected,
          paint: unexpected,
          picture: unexpected
        },
        queries: {readLocale: unexpected},
        telemetry: {liveContexts: unexpected, metadata: unexpected, settledContexts: unexpected}
      },
      drive: async (_input, observe) => {
        await observe({type: 'stage', stage: 'hide'});
        return scenario;
      },
      reference: async () => reference,
      fonts: async () => []
    },
    report: {
      measure: buildRecoveryReport,
      verify: (measurement) => {
        events.push('verdict');
        verifyRecoveryVerdict(measurement);
      }
    }
  };
}

test('recovery retains its measured report before the real verdict rejects stale pixels', async () => {
  const trace = await readFile(new URL('../replay/fixtures/synthetic-v1/trace.bin', import.meta.url));
  const reference = makeFrame(trace, 'reference-picture');
  const recovered = makeFrame(trace, 'stale-picture');
  const events: string[] = [];
  const retainedReports: unknown[] = [];
  const journal = makeJournal(events, retainedReports);
  const ports = makePorts(makeScenario(trace, recovered), reference, journal, events);

  await expect(recovery(makeInput(trace), ports)).rejects.toThrow('mismatch');

  expect(events).toEqual(['stage:hide', 'stage:reference', 'stage:comparison', 'report', 'verdict']);
  expect(retainedReports).toHaveLength(1);
  expect(retainedReports[0]).toMatchObject({
    signature: recovered.signature,
    reference: reference.signature,
    difference: {cells: false, picture: true}
  });
});
