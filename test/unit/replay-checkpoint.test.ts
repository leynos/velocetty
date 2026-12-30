/**
 * @file Keep checkpoint reads separate from the PTY command that precedes them.
 * The injected reader checks checkpoint order and signatures without running Electron or a live shell.
 */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {assertDeliveredPrefix, fingerprint} from '../replay/compare';
import {writeCheckpoint} from '../replay/checkpoint-delivery';
import {paintAndReadCheckpointFrame, readCheckpointState} from '../replay/checkpoint-read';
import {deliverCheckpoint} from '../replay/replay-checkpoints';
import {visiblePorts} from '../replay/replay-visible';
import {digest} from '../replay/digest';

test('checkpoint queries read cells and picture without writing input', async () => {
  const events: string[] = [];
  const page = {
    keyboard: {
      insertText: () => {
        throw new Error('PTY write in query');
      }
    }
  };
  const state = {lines: [], cursor: [0, 0], columns: 12, rows: 4, buffer: 'normal', scrollback: 0};
  const image = Buffer.from('frame');
  const picture = digest(image);
  const reader = {
    snapshot: async () => {
      events.push('state');
      return state;
    },
    paintAndCaptureFrame: async (_page: typeof page, accepted: readonly string[]) => {
      events.push('paint and capture');
      expect(accepted).toEqual([picture]);
      return {first: image, latest: image, delayed: false, attempts: 1, picture};
    },
    contexts: async () => {
      events.push('contexts');
      return 1;
    }
  };
  const observed = await readCheckpointState(page, reader);
  const result = await paintAndReadCheckpointFrame(page, observed, [picture], reader);
  expect(events).toEqual(['state', 'paint and capture', 'contexts']);
  expect(result.signature).toEqual(fingerprint(state, picture));
  expect(result.contexts).toBe(1);
});

test('checkpoint command samples while the writer is still pending', async () => {
  const events: string[] = [];
  const page = {id: 'pane'};
  const pending = Promise.withResolvers<{bytes: number}>();
  const sample = writeCheckpoint(
    page,
    async () => {
      events.push('write');
      return pending.promise;
    },
    async (target, delivery, now) => {
      events.push('sample');
      expect(target).toBe(page);
      expect(now()).toBe(42);
      return delivery;
    },
    () => 42
  );
  expect(events).toEqual(['write', 'sample']);
  pending.resolve({bytes: 12});
  expect(await sample).toEqual({bytes: 12});
});

test('checkpoint delivery enforces pacing after a paused fixture deadline', async () => {
  const events: string[] = [];
  const point = visiblePorts.references.fixture.expectedCheckpoints[1];
  let sentMs = 4;
  const session = {
    page: z.custom<Parameters<typeof deliverCheckpoint>[0]['page']>(() => true).parse({}),
    home: '/unused',
    trace: Buffer.alloc(0),
    now: () => 0,
    ptyFiles: z.custom<Parameters<typeof deliverCheckpoint>[0]['ptyFiles']>(() => true).parse({}),
    visible: {
      commands: {
        deliver: async () => {
          events.push('command');
          return {requested: [], emitted: [{offset: 21, length: 3, atMs: 44, sentMs}]};
        },
        sampleDelivery: async (_page, pending) => {
          events.push('sample');
          return {schedule: await pending, filmstrip: []};
        }
      }
    }
  } satisfies Parameters<typeof deliverCheckpoint>[0];

  await deliverCheckpoint(session, 21, point);
  expect(events).toEqual(['command', 'sample']);
  for (const invalid of [0, 30]) {
    sentMs = invalid;
    await expect(deliverCheckpoint(session, 21, point)).rejects.toThrow('Writer timing mismatch');
  }
});

test('the delivery verifier checks the complete prefix after its state read', () => {
  const writes = [{data: 'READY'}, {data: ' DONE'}];
  expect(() => assertDeliveredPrefix({writes}, digest(Buffer.from('READY DONE')), 'cleanup')).not.toThrow();
  expect(() =>
    assertDeliveredPrefix({writes: writes.slice(0, 1)}, digest(Buffer.from('READY DONE')), 'cleanup')
  ).toThrow('Delivery mismatch at cleanup');
});
