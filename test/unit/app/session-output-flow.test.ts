/** @file Per-session parser backpressure invariants. */
import {describe, expect, test} from 'bun:test';

import {OUTPUT_HIGH_WATER_BYTES, OUTPUT_LOW_WATER_BYTES, SessionOutputFlow} from '../../../app/session-output-flow';

describe('SessionOutputFlow', () => {
  test('pauses above the high watermark and resumes below the low watermark', () => {
    const transitions: boolean[] = [];
    const flow = new SessionOutputFlow((paused) => transitions.push(paused));

    flow.recordProduced(OUTPUT_HIGH_WATER_BYTES);
    expect(transitions).toEqual([true]);
    expect(flow.acknowledge(OUTPUT_HIGH_WATER_BYTES - OUTPUT_LOW_WATER_BYTES)).toBe(true);
    expect(transitions).toEqual([true, false]);
  });

  test('rejects acknowledgements beyond produced output and after closure', () => {
    const flow = new SessionOutputFlow(() => {});
    flow.recordProduced(12);

    expect(flow.acknowledge(13)).toBe(false);
    expect(flow.acknowledge(8)).toBe(true);
    expect(flow.acknowledge(7)).toBe(false);
    flow.close();
    expect(flow.acknowledge(12)).toBe(false);
  });
  test('varied production and acknowledgements preserve hysteresis invariants', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const status = {paused: false};
      let produced = 0;
      let acknowledged = 0;
      let state = seed;
      const flow = new SessionOutputFlow((value) => {
        status.paused = value;
      });
      for (let step = 0; step < 100; step++) {
        state = (state * 16_807) % 2_147_483_647;
        if (state % 3 && !status.paused) {
          const bytes = 1 + (state % 65_536);
          produced += bytes;
          flow.recordProduced(bytes);
        } else {
          acknowledged += Math.floor((produced - acknowledged) / 2);
          expect(flow.acknowledge(acknowledged)).toBe(true);
        }
        expect(flow.produced).toBe(produced);
        if (produced - acknowledged >= OUTPUT_HIGH_WATER_BYTES) expect(status.paused).toBe(true);
        if (produced - acknowledged <= OUTPUT_LOW_WATER_BYTES) expect(status.paused).toBe(false);
        expect(produced - acknowledged).toBeLessThan(OUTPUT_HIGH_WATER_BYTES + 65_536);
      }
      expect(flow.acknowledge(produced)).toBe(true);
      expect(status.paused).toBe(false);
      flow.close();
    }
  });
});
