/** @file Per-session parser backpressure invariants. */
import {describe, expect, test} from 'bun:test';
import fc from 'fast-check';

import DataBatcher from '../../../app/session-data-batcher';
import type {FlushScheduler} from '../../../app/session-data-batcher';
import {OUTPUT_HIGH_WATER_BYTES, OUTPUT_LOW_WATER_BYTES, SessionOutputFlow} from '../../../app/session-output-flow';
import {fastCheckRunCount} from '../../testUtils/fast-check-runs';

const noOpScheduler: FlushScheduler = () => () => {};
const accepted = (total: number) => ({kind: 'accepted', total}) as const;

type FlowEvent =
  | {kind: 'produce'; bytes: number}
  | {kind: 'acknowledge'; advance: number}
  | {kind: 'reapply'}
  | {kind: 'close'};

type FlowModel = {produced: number; acknowledged: number; paused: boolean; closed: boolean};

const applyProducedBytes = (bytes: number, model: FlowModel, flow: SessionOutputFlow): boolean[] => {
  if (model.closed) {
    expect(flow.recordProduced(bytes)).toEqual({kind: 'refused', reason: 'closed', total: model.produced});
    return [];
  }
  model.produced += bytes;
  const shouldPause = !model.paused && model.produced - model.acknowledged >= OUTPUT_HIGH_WATER_BYTES;
  model.paused ||= shouldPause;
  expect(flow.recordProduced(bytes)).toEqual(accepted(model.produced));
  return shouldPause ? [true] : [];
};

const applyAcknowledgementAdvance = (advance: number, model: FlowModel, flow: SessionOutputFlow): boolean[] => {
  const next = Math.min(model.produced, model.acknowledged + advance);
  if (model.closed) {
    expect(flow.acknowledge(next)).toBe(false);
    return [];
  }
  model.acknowledged = next;
  const shouldResume = model.paused && model.produced - model.acknowledged <= OUTPUT_LOW_WATER_BYTES;
  model.paused = shouldResume ? false : model.paused;
  expect(flow.acknowledge(next)).toBe(true);
  return shouldResume ? [false] : [];
};

const applyFlowEvent = (event: FlowEvent, model: FlowModel, flow: SessionOutputFlow): boolean[] => {
  switch (event.kind) {
    case 'produce': {
      return applyProducedBytes(event.bytes, model, flow);
    }
    case 'acknowledge': {
      return applyAcknowledgementAdvance(event.advance, model, flow);
    }
    case 'reapply': {
      flow.reapplyPause();
      return !model.closed && model.paused ? [true] : [];
    }
    case 'close': {
      model.closed = true;
      flow.close();
      return [];
    }
  }
};

describe('SessionOutputFlow', () => {
  test('pauses above the high watermark and resumes below the low watermark', () => {
    const transitions: boolean[] = [];
    const flow = new SessionOutputFlow((paused) => transitions.push(paused));

    expect(flow.recordProduced(OUTPUT_HIGH_WATER_BYTES)).toEqual(accepted(OUTPUT_HIGH_WATER_BYTES));
    expect(transitions).toEqual([true]);
    expect(flow.acknowledge(OUTPUT_HIGH_WATER_BYTES - OUTPUT_LOW_WATER_BYTES)).toBe(true);
    expect(transitions).toEqual([true, false]);
  });

  test('rejects acknowledgements beyond produced output and after closure', () => {
    const flow = new SessionOutputFlow(() => {});
    expect(flow.recordProduced(12)).toEqual(accepted(12));

    expect(flow.acknowledge(13)).toBe(false);
    expect(flow.acknowledge(8)).toBe(true);
    expect(flow.acknowledge(7)).toBe(false);
    flow.close();
    expect(flow.acknowledge(12)).toBe(false);
  });

  test('holds high-volume euro output until the cumulative parser acknowledgement', () => {
    const uid = 'session-uid';
    const output: string[] = [];
    let paused = false;
    const flow = new SessionOutputFlow((value) => {
      paused = value;
    });
    const batcher = new DataBatcher(
      uid,
      (data) => {
        output.push(data.slice(uid.length));
        flow.recordProduced(Buffer.byteLength(data.slice(uid.length), 'utf8'));
      },
      noOpScheduler
    );
    const chunk = Buffer.from('€'.repeat(1000));
    for (let index = 0; index < 180; index++) batcher.write(chunk);
    batcher.flush();

    expect(output.join('')).toBe('€'.repeat(180_000));
    expect(flow.produced).toBe(540_000);
    expect(paused).toBe(true);
    expect(flow.acknowledge(flow.produced)).toBe(true);
    expect(paused).toBe(false);
  });

  test('reapplies backpressure to a replacement PTY until acknowledgement', () => {
    const states: boolean[] = [];
    const flow = new SessionOutputFlow((paused) => states.push(paused));
    expect(flow.recordProduced(OUTPUT_HIGH_WATER_BYTES)).toEqual(accepted(OUTPUT_HIGH_WATER_BYTES));
    expect(states).toEqual([true]);

    flow.reapplyPause();
    expect(states).toEqual([true, true]);
    expect(flow.acknowledge(OUTPUT_HIGH_WATER_BYTES)).toBe(true);
    expect(states).toEqual([true, true, false]);
  });

  test('accepts zero-byte production and same-value acknowledgements without closing', () => {
    const flow = new SessionOutputFlow(() => {});
    expect(flow.recordProduced(0)).toEqual(accepted(0));
    expect(flow.acknowledge(0)).toBe(true);
    expect(flow.recordProduced(1)).toEqual(accepted(1));
    const sameValueAcknowledgements = [flow.acknowledge(1), flow.acknowledge(1)];
    expect(sameValueAcknowledgements).toEqual([true, true]);
    expect(flow.recordProduced(1)).toEqual(accepted(2));
  });

  test('invalid production refuses without closing while exhaustion closes once', () => {
    const flow = new SessionOutputFlow(() => {}, undefined, {
      producedBytes: Number.MAX_SAFE_INTEGER,
      acknowledgedBytes: Number.MAX_SAFE_INTEGER
    });
    expect(flow.recordProduced(-1)).toEqual({kind: 'refused', reason: 'invalid', total: Number.MAX_SAFE_INTEGER});
    expect(flow.acknowledge(Number.MAX_SAFE_INTEGER)).toBe(true);
    const refusals = [flow.recordProduced(1), flow.recordProduced(1)];
    expect(refusals).toEqual([
      {kind: 'refused', reason: 'exhausted', total: Number.MAX_SAFE_INTEGER},
      {kind: 'refused', reason: 'closed', total: Number.MAX_SAFE_INTEGER}
    ]);
  });

  test('generated transition sequences preserve hysteresis boundary invariants', () => {
    const produceSizeArbitrary = fc.oneof(
      fc.constantFrom(
        1,
        OUTPUT_LOW_WATER_BYTES - 1,
        OUTPUT_LOW_WATER_BYTES,
        OUTPUT_LOW_WATER_BYTES + 1,
        OUTPUT_HIGH_WATER_BYTES - 1,
        OUTPUT_HIGH_WATER_BYTES,
        OUTPUT_HIGH_WATER_BYTES + 1,
        600 * 1024
      ),
      fc.integer({min: 1, max: 600 * 1024})
    );
    const acknowledgeAdvanceArbitrary = fc.oneof(
      fc.constantFrom(0, 1, OUTPUT_LOW_WATER_BYTES - 1, OUTPUT_LOW_WATER_BYTES, OUTPUT_LOW_WATER_BYTES + 1),
      fc.integer({min: 0, max: 600 * 1024})
    );
    const eventArbitrary: fc.Arbitrary<FlowEvent> = fc.oneof(
      produceSizeArbitrary.map((bytes) => ({kind: 'produce', bytes}) as const),
      acknowledgeAdvanceArbitrary.map((advance) => ({kind: 'acknowledge', advance}) as const),
      fc.constant({kind: 'reapply'} as const),
      fc.constant({kind: 'close'} as const)
    );
    const boundarySequence: FlowEvent[] = [
      {kind: 'produce', bytes: OUTPUT_HIGH_WATER_BYTES - 1},
      {kind: 'produce', bytes: 1},
      {kind: 'produce', bytes: 1},
      {kind: 'acknowledge', advance: OUTPUT_HIGH_WATER_BYTES - OUTPUT_LOW_WATER_BYTES - 1},
      {kind: 'acknowledge', advance: 1},
      {kind: 'acknowledge', advance: 1}
    ];

    fc.assert(
      fc.property(fc.array(eventArbitrary, {minLength: 1, maxLength: 100}), (generatedEvents) => {
        const model: FlowModel = {produced: 0, acknowledged: 0, paused: false, closed: false};
        const transitions: boolean[] = [];
        const flow = new SessionOutputFlow((isPaused) => transitions.push(isPaused));
        for (const event of [...boundarySequence, ...generatedEvents]) {
          const transitionCount = transitions.length;
          const expectedTransitions = applyFlowEvent(event, model, flow);
          expect(transitions.slice(transitionCount)).toEqual(expectedTransitions);
          expect(flow.produced).toBe(model.produced);
          if (model.paused && !model.closed) {
            expect(model.produced - model.acknowledged).toBeGreaterThan(OUTPUT_LOW_WATER_BYTES);
          }
          if (!model.paused && !model.closed) {
            expect(model.produced - model.acknowledged).toBeLessThan(OUTPUT_HIGH_WATER_BYTES);
          }
        }
      }),
      {numRuns: fastCheckRunCount(), seed: 20_261_221}
    );
  });
});
