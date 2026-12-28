/**
 * @file Keep checkpoint reads separate from the PTY command that precedes them.
 * The injected reader checks checkpoint order and signatures without running Electron or a live shell.
 */
import {expect, test} from 'bun:test';
import {assertDeliveredPrefix, fingerprint} from '../replay/compare';
import {writeCheckpoint} from '../replay/checkpoint-delivery';
import {paintAndReadCheckpointFrame, readCheckpointState} from '../replay/checkpoint-read';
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

test('checkpoint command starts the injected writer before sampling', async () => {
  const events: string[] = [];
  const page = {id: 'pane'};
  const sample = await writeCheckpoint(
    page,
    async () => {
      events.push('write');
      return {bytes: 12};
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
  expect(sample).toEqual({bytes: 12});
});

test('the delivery verifier checks the complete prefix after its state read', () => {
  const writes = [{data: 'READY'}, {data: ' DONE'}];
  expect(() => assertDeliveredPrefix({writes}, digest(Buffer.from('READY DONE')), 'cleanup')).not.toThrow();
  expect(() =>
    assertDeliveredPrefix({writes: writes.slice(0, 1)}, digest(Buffer.from('READY DONE')), 'cleanup')
  ).toThrow('Delivery mismatch at cleanup');
});
