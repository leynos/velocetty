/** @file Prove failed replay checks retain their preceding observations. */
import {expect, test} from 'bun:test';
import type {Session} from '../replay/replay-passes';
import {captureAndRetainPass, retainAndVerifyEnvironment, visiblePorts} from '../replay/replay-visible';
import {replayEvidence} from '../replay/run-evidence';
import {localPtyFiles} from '../replay/pty-files';
import {prepare} from '../replay/pty';
import {resetProbe} from '../replay/probe';
import {recovery} from '../replay/recovery';
import {assertFinalSentinel, verify} from '../replay/compare';

function session(): Session {
  // SAFETY: Injected ports replace every browser call. A direct Playwright operation fails this test.
  const page = {} as Session['page'];
  // SAFETY: Only metadata would access the application and the fixture replaces it.
  const app = {} as Session['app'];
  return {
    page,
    app,
    home: '',
    destination: '',
    lang: 'C',
    rendererUtilsPath: '',
    trace: Buffer.alloc(0),
    now: () => 0,
    ptyFiles: localPtyFiles,
    commands: {prepare, resetProbe, recovery},
    soak: {capture: captureAndRetainPass, verify, assertFinalSentinel},
    dependencies: {xterm: 'test', nodePty: 'test', electronMksnapshot: 'test'},
    visible: {
      ...visiblePorts,
      commands: {
        ...visiblePorts.commands,
        paint: async () => {},
        deliver: async () => ({requested: [], emitted: [], shellLocale: {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'}}),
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
        frame: visiblePorts.reader.frame,
        contexts: visiblePorts.reader.contexts
      }
    }
  };
}

test('retain the observed state before rejecting a truncated prefix', async () => {
  const checkpoints: unknown[] = [];
  const evidence = {
    ...replayEvidence('unused'),
    checkpoint: async (value: unknown) => {
      checkpoints.push(value);
    }
  };
  await expect(captureAndRetainPass(session(), evidence)).rejects.toThrow('Delivery mismatch');
  expect(checkpoints).toMatchObject([{stage: 'delivery'}, {stage: 'capture', state: {writes: []}}]);
});

test('retain the visual environment before rejecting the viewport', async () => {
  const observations: unknown[] = [];
  const evidence = {
    ...replayEvidence('unused'),
    visualEnvironment: async (value: unknown) => {
      observations.push(value);
    }
  };
  await expect(retainAndVerifyEnvironment(session(), evidence)).rejects.toThrow('Unexpected replay environment');
  expect(observations).toMatchObject([{viewport: [10, 5], scale: 2}]);
});
