/**
 * @file Check replay evidence ordering with injected browser and file ports.
 * The visible pass must retain delivery and environment observations before reporting a failed verdict.
 */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Session} from '../replay/replay-passes';
import {readDisplay, retainAndVerifyEnvironment, visiblePorts} from '../replay/replay-visible';
import {replayEvidence} from '../replay/run-evidence';
import {localPtyFiles} from '../replay/pty-files';
import {replayPtyCommands} from '../replay/pty-runtime';
import {checkpointPassSteps, deliverAndRetainPass} from '../replay/replay-checkpoints';
import {digest} from '../replay/digest';

function session(): Session {
  // SAFETY: Injected ports replace every browser call. A direct Playwright operation fails this test.
  const page = {} as Session['page'];
  // SAFETY: Only metadata would access the application and the fixture replaces it.
  const app = {} as Session['app'];
  return {
    page,
    app,
    home: '',
    lang: 'C',
    rendererUtilsPath: '',
    trace: Buffer.alloc(0),
    now: () => 0,
    ptyFiles: localPtyFiles,
    commands: {prepare: replayPtyCommands.prepare},
    soak: checkpointPassSteps,
    dependencies: {xterm: 'test', nodePty: 'test', electronMksnapshot: 'test'},
    visible: {
      ...visiblePorts,
      commands: {
        ...visiblePorts.commands,
        paint: async () => {},
        deliver: async () => ({requested: [], emitted: []}),
        sampleDelivery: async (_page, pending) => ({schedule: await pending, filmstrip: []}),
        fonts: async () => []
      },
      // SAFETY: The environment reader only projects these four metadata fields.
      reader: {
        ...visiblePorts.reader,
        metadata: async () =>
          ({display: {size: {width: 10, height: 5}, scaleFactor: 1}, viewport: [10, 5], angle: 'test'}) as Awaited<
            ReturnType<typeof visiblePorts.reader.metadata>
          >,
        scale: async () => 2,
        snapshot: async () => ({
          lines: [],
          columns: 1,
          rows: 1,
          buffer: 'normal',
          cursor: [0, 0],
          scrollback: 0,
          writes: [],
          frames: [],
          font: 'test',
          scale: 2
        }),
        picture: async () => Buffer.alloc(0),
        paintAndCaptureFrame: visiblePorts.reader.paintAndCaptureFrame,
        readLocale: async () => ({LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'}),
        contexts: visiblePorts.reader.contexts
      }
    }
  };
}

function checkpointState(trace: Buffer): Awaited<ReturnType<typeof visiblePorts.reader.snapshot>> {
  return {
    lines: [],
    columns: 1,
    rows: 1,
    buffer: 'normal',
    cursor: [0, 0],
    scrollback: 0,
    writes: [{data: trace.toString(), lag: 0}],
    frames: [],
    font: 'test',
    scale: 1
  };
}

function checkpointCommands(events: string[]): Session['visible']['commands'] {
  return {
    ...visiblePorts.commands,
    paint: async () => {
      events.push('paint');
    },
    deliver: async () => {
      events.push('deliver');
      return {requested: [], emitted: []};
    },
    sampleDelivery: async (_page, pending) => {
      events.push('sample-start');
      const schedule = await pending;
      events.push('sample-finish');
      return {schedule, filmstrip: []};
    }
  };
}

function checkpointReader(
  events: string[],
  state: Awaited<ReturnType<typeof visiblePorts.reader.snapshot>>,
  pixel: string
): Session['visible']['reader'] {
  return {
    ...visiblePorts.reader,
    snapshot: async () => {
      events.push('read-state');
      return state;
    },
    paintAndCaptureFrame: async () => {
      events.push('read-frame');
      return {first: Buffer.from(pixel), latest: Buffer.from(pixel), picture: pixel, delayed: false, attempts: 1};
    },
    readLocale: async () => {
      events.push('read-locale');
      return {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'};
    },
    contexts: async () => {
      events.push('read-contexts');
      return 1;
    }
  };
}

function checkpointEvidence(events: string[]): ReturnType<typeof replayEvidence> {
  return {
    ...replayEvidence('unused'),
    checkpoint: async (value) => {
      const {stage} = z.object({stage: z.enum(['delivery', 'capture'])}).parse(value);
      events.push(`checkpoint:${stage}`);
    },
    sample: async () => {
      events.push('retain');
    }
  };
}

function checkpointPass(events: string[], observedState?: Awaited<ReturnType<typeof visiblePorts.reader.snapshot>>) {
  const replay = session();
  const trace = Buffer.from('trace');
  const pixel = 'current-frame';
  const fixture = {
    ...visiblePorts.references.fixture,
    expectedCheckpoints: [{id: 'single', byteOffset: trace.length, prefixSha256: digest(trace)}]
  };
  replay.trace = trace;
  replay.visible = {
    ...replay.visible,
    commands: checkpointCommands(events),
    reader: checkpointReader(events, observedState ?? checkpointState(trace), pixel),
    references: {
      ...visiblePorts.references,
      baseline: [{id: 'single', signature: {cells: 'unused', picture: pixel}}],
      fixture
    }
  };
  replay.soak = {
    ...checkpointPassSteps,
    verifyCheckpointDelivery: (state, point) => {
      events.push('verify');
      checkpointPassSteps.verifyCheckpointDelivery(state, point);
    },
    paintAndMeasureCheckpoint: (page, point, input, ports) => {
      events.push('checkpoint-paint');
      return checkpointPassSteps.paintAndMeasureCheckpoint(page, point, input, ports);
    }
  };
  return {replay, evidence: checkpointEvidence(events)};
}

test('retain the observed state before rejecting a truncated prefix', async () => {
  const events: string[] = [];
  const checkpoints: unknown[] = [];
  const evidence = {
    ...replayEvidence('unused'),
    checkpoint: async (value: unknown) => {
      checkpoints.push(value);
    }
  };
  const trace = Buffer.from('trace');
  const incomplete = {...checkpointState(trace), writes: []};
  const {replay} = checkpointPass(events, incomplete);
  await expect(deliverAndRetainPass(replay, evidence, replay.soak)).rejects.toThrow('Delivery mismatch');
  expect(checkpoints).toMatchObject([{stage: 'delivery'}, {stage: 'capture', state: {writes: []}}]);
  expect(events).toContain('verify');
  expect(events).not.toContain('checkpoint-paint');
  expect(events).not.toContain('read-frame');
});

test('the pass delivers, reads and retains each checkpoint through separate ports', async () => {
  const events: string[] = [];
  const {replay, evidence} = checkpointPass(events);

  await deliverAndRetainPass(replay, evidence, replay.soak);

  expect(events).toEqual([
    'paint',
    'checkpoint:delivery',
    'deliver',
    'sample-start',
    'sample-finish',
    'read-locale',
    'read-state',
    'checkpoint:capture',
    'verify',
    'checkpoint-paint',
    'read-frame',
    'read-contexts',
    'retain'
  ]);
});

test('the display query does not mount a font sample', async () => {
  const input = session();
  const display = await readDisplay({...input, visible: {reader: input.visible.reader}});
  expect(display).toMatchObject({viewport: [10, 5], scale: 2});
});

test('retain the visual environment before rejecting the viewport', async () => {
  const observations: unknown[] = [];
  const evidence = {
    ...replayEvidence('unused'),
    visualEnvironment: async (value: unknown) => {
      observations.push(value);
    }
  };
  const input = session();
  const visual = {...(await readDisplay(input)), fonts: []};
  await expect(
    retainAndVerifyEnvironment(visual, input.visible.references.visualEnvironment, evidence)
  ).rejects.toThrow('Unexpected replay environment');
  expect(observations).toMatchObject([{viewport: [10, 5], scale: 2}]);
});
