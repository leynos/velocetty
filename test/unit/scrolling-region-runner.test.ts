/** @file Exercise cycle reset and PTY readiness through the runner's renderer callbacks. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {z} from 'zod';
import {prepare, resetTerminal, type CyclePorts} from '../replay/scrolling-region/runner';

function fixture() {
  const events: string[] = [];
  const lines = ['REA', 'READY', 'READY'];
  const term = {
    cols: 80,
    rows: 24,
    resize(columns: number, rows: number) {
      this.cols = columns;
      this.rows = rows;
    },
    reset() {
      events.push('reset');
    },
    buffer: {
      active: {
        baseY: 2,
        getLine(row: number) {
          expect(row).toBe(2);
          const text = lines.shift();
          if (!text) throw new Error('Unexpected readiness poll');
          events.push(text);
          return {translateToString: () => text};
        }
      }
    }
  };
  const probe = {term, writes: ['old data'], frames: [1]};
  // SAFETY: withProbe only evaluates the operation on the handle and disposes it.
  const page = z
    .custom<Page>(
      (value) =>
        z
          .object({
            evaluateHandle: z.function(),
            evaluate: z.function(),
            locator: z.function(),
            keyboard: z.object({
              insertText: z.function(),
              press: z.function()
            })
          })
          .safeParse(value).success
    )
    .parse({
      evaluateHandle: async () => ({
        evaluate: async <R>(read: (input: typeof probe) => R) => read(probe),
        dispose: async () => {}
      }),
      evaluate: async () => {
        events.push('settle');
      },
      locator: () => ({first: () => ({click: async () => {}})}),
      keyboard: {insertText: async () => {}, press: async () => {}}
    });
  return {events, page, probe};
}

test('a new cycle resets parser state and clears earlier measurements on the required grid', async () => {
  const {events, page, probe} = fixture();
  await resetTerminal(page);
  expect([probe.term.cols, probe.term.rows]).toEqual([12, 8]);
  expect(events).toEqual(['reset', 'settle']);
  expect(probe.writes).toEqual([]);
  expect(probe.frames).toEqual([]);
});

test('a terminal that refused the grid resize cannot start a cycle', async () => {
  const {page, probe} = fixture();
  probe.term.resize = () => {};
  await expect(resetTerminal(page)).rejects.toThrow('Region probe requires a 12 by 8 grid');
});

function readinessPorts(events: string[]): CyclePorts {
  const images = [Buffer.of(3), Buffer.of(4)];
  return {
    delivery: {
      handshake: async () => {
        events.push('handshake');
      },
      deliver: async (bytes, expected) => {
        expect(expected).toBe(bytes.length);
        expect(Buffer.from(bytes).toString()).toEndWith('READY');
        events.push('marker');
      },
      deliverChunks: async () => {
        throw new Error('Unexpected trace');
      }
    },
    reset: async () => {
      events.push('reset');
    },
    capture: {
      captureScreen: async () => {
        const png = images.shift();
        if (!png) throw new Error('Unexpected screen capture');
        return png;
      },
      decode: async (png) => {
        const height = png.readUInt8();
        events.push('ink ' + height);
        return {width: 2, height, rgba: Array.from({length: height}, () => [0, 0, 0, 255, 255, 255, 255, 255]).flat()};
      }
    },
    snapshot: async () => {
      throw new Error('Unexpected snapshot');
    },
    settle: async () => {}
  };
}

test('setup waits for the parsed marker before accepting four visible scanlines', async () => {
  const {page, events} = fixture();
  await prepare(page, readinessPorts(events));
  expect(events).toEqual(['handshake', 'reset', 'marker', 'REA', 'READY', 'ink 3', 'READY', 'ink 4']);
});

test('a readiness failure retains the captured image and original cause', async () => {
  const {page, events} = fixture();
  const ports = readinessPorts(events);
  const cause = new Error('Cannot decode marker');
  const capture = {
    ...ports.capture,
    decode: async () => {
      throw cause;
    }
  };
  await expect(prepare(page, {...ports, capture})).rejects.toMatchObject({
    name: 'PictureError',
    id: 'readiness',
    png: Buffer.of(3),
    cause
  });
});
