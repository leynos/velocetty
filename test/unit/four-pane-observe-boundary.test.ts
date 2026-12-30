/** @file Verify capture failures retain pane identities until the restore boundary handles them. */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Surface} from '../replay/four-pane/captures';
import {
  captureSelectedGlyphEvidence,
  captureSelectedGlyphFrames,
  GlyphCaptureFailure
} from '../replay/four-pane/observe';
import {checkpointPorts} from '../replay/four-pane/checkpoints';
import {restorePorts} from '../replay/four-pane/restore-evidence';

const markers = ['00 07 comm', 'notcurses-demo', 'BAUD-CHAFA-2', 'EffectRegistry Demo'];
const states = [0, 1, 2, 3].map((pane) => ({
  uid: `uid-${pane}`,
  generation: pane + 1,
  cols: 80,
  rows: 24,
  lines: [markers[pane]],
  fontFamily: 'monospace',
  fontSize: 12
}));

const surface = z
  .custom<Surface>(() => true)
  .parse({
    page: {
      locator: () => ({
        evaluateAll: async () => {
          throw new Error('screen inaccessible');
        }
      })
    },
    app: {evaluate: async () => 1}
  });

test('capture reports a typed environmental failure with probe identity', async () => {
  try {
    await captureSelectedGlyphFrames(surface, states);
    throw new Error('The capture unexpectedly succeeded');
  } catch (error) {
    expect(error).toBeInstanceOf(GlyphCaptureFailure);
    if (!(error instanceof GlyphCaptureFailure)) throw error;
    expect(error.message).toBe('screen inaccessible');
    expect(error.frames).toEqual([]);
    expect(error.selections[0]).toMatchObject({status: 'ready', probe: {pane: 0, uid: 'uid-0'}});
  }
});

test('sample and restore boundaries turn the failure into explicit incomplete evidence', async () => {
  const sample = await captureSelectedGlyphEvidence(surface, states);
  const restore = await restorePorts(surface).capture(states);
  expect(sample).toHaveLength(4);
  expect(sample[0]).toMatchObject({pane: 0, uid: 'uid-0', generation: 1, status: 'incomplete'});
  expect(restore.frames).toEqual([]);
  expect(restore.evidence.map(({uid, generation}) => ({uid, generation}))).toEqual(
    states.map(({uid, generation}) => ({uid, generation}))
  );
});

test('a reference failure after capture retains the measured frames', async () => {
  const png = Buffer.from('measured');
  const areas = states.map(() => ({x: 0, y: 0, width: 800, height: 480}));
  let reads = 0;
  const captured = z
    .custom<Surface>(() => true)
    .parse({
      page: {
        locator: () => ({evaluateAll: async () => areas}),
        evaluate: async () => {
          if (++reads === 2) throw new Error('reference unavailable');
          return [];
        }
      },
      app: {
        evaluate: async (_callback: unknown, regions?: unknown) =>
          regions ? states.map(() => png.toString('base64')) : 1
      }
    });
  const restore = await restorePorts(captured).capture(states);
  expect(reads).toBe(2);
  reads = 0;
  const checkpoint = checkpointPorts(captured, {now: () => 0, sleep: async () => {}});
  const timed = await checkpoint.captureGlyphs(
    states.map((state) => ({...state, dom: true, webgl: false, canvas: false})),
    [
      {
        status: 'ready',
        checkpoint: {
          pane: 0,
          workload: 'recap',
          marker: '0',
          witness: '0',
          row: 0,
          column: 0,
          cells: [{row: 0, column: 0}]
        }
      }
    ]
  );
  expect(timed.frames).toEqual(states.map(() => png));
  expect(timed.results[0]).toMatchObject({valid: false, reason: 'reference unavailable'});
  expect(restore.frames.map((frame) => frame.png)).toEqual(states.map(() => png));
  expect(restore.evidence[0]).toMatchObject({status: 'incomplete', reason: 'reference unavailable'});
});
