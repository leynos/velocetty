/** @file Checks generated replay requests against an independent credit model. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import type {TerminalRequest, TerminalSize} from '../../lib/transport';
import {replayHost} from '../browser-terminal/replay';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const WINDOW_BYTES = 65_536;
type SessionId = 'A' | 'B';
type RecordedEvent = {type: 'data'; session: string; length: number} | {type: 'exit'; session: string; code: number};

const sessionArbitrary = fc.constantFrom<SessionId>('A', 'B');
const sizeNumberArbitrary = fc.oneof(
  fc.integer({min: -2, max: 200}),
  fc.constantFrom(0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1)
);
const sizeArbitrary: fc.Arbitrary<TerminalSize> = fc.record({cols: sizeNumberArbitrary, rows: sizeNumberArbitrary});
const inputBytesArbitrary = fc
  .oneof(fc.integer({min: 0, max: 70_000}), fc.constantFrom(65_535, 65_536, 65_537))
  .map((length) => new Uint8Array(length));
const creditBytesArbitrary = fc.oneof(
  fc.integer({min: -1, max: 70_000}),
  fc.constantFrom(0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER)
);

const requestArbitrary: fc.Arbitrary<TerminalRequest> = fc.oneof(
  fc.record({type: fc.constant('open' as const), session: sessionArbitrary, size: sizeArbitrary}),
  fc.record({type: fc.constant('input' as const), session: sessionArbitrary, bytes: inputBytesArbitrary}),
  fc.record({type: fc.constant('resize' as const), session: sessionArbitrary, size: sizeArbitrary}),
  fc.record({type: fc.constant('credit' as const), session: sessionArbitrary, bytes: creditBytesArbitrary}),
  fc.record({type: fc.constant('close' as const), session: sessionArbitrary})
);

const outputLength = (session: string) =>
  new TextEncoder().encode(Array.from({length: 80}, (_, row) => `${session}-${row}`).join('\r\n')).length;

const isValidSize = (size: TerminalSize) =>
  [size.cols, size.rows].every((value) => Number.isSafeInteger(value) && value > 0);

/** Adds one output event only when the independent balance permits it. */
const modelOutput = (
  session: string,
  length: number,
  balances: Map<string, number>,
  events: RecordedEvent[]
): string | null => {
  const available = balances.get(session);
  if (available === undefined) return 'Unknown session';
  if (length > available) return 'Outside replay credit';
  if (length === 0) return null;
  balances.set(session, available - length);
  events.push({type: 'data', session, length});
  return null;
};

const modelOpen = (session: string, balances: Map<string, number>, events: RecordedEvent[]) => {
  if (balances.has(session) || balances.size >= 2) return 'Invalid replay session';
  balances.set(session, WINDOW_BYTES);
  return modelOutput(session, outputLength(session), balances, events);
};

const modelCredit = (session: string, bytes: number, available: number, balances: Map<string, number>) => {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return 'Invalid credit';
  if (available + bytes > WINDOW_BYTES) return 'Excess credit';
  balances.set(session, available + bytes);
  return null;
};

const modelActiveSession = (
  request: Extract<TerminalRequest, {type: 'input' | 'credit' | 'close'}>,
  balances: Map<string, number>,
  events: RecordedEvent[]
) => {
  const available = balances.get(request.session);
  if (available === undefined) return 'Unknown session';
  if (request.type === 'input') return modelOutput(request.session, request.bytes.length, balances, events);
  if (request.type === 'credit') return modelCredit(request.session, request.bytes, available, balances);
  balances.delete(request.session);
  events.push({type: 'exit', session: request.session, code: 0});
  return null;
};

const modelResize = (session: string, balances: Map<string, number>) =>
  balances.has(session) ? null : 'Unknown session';

/** Applies one request to the independent replay contract model. */
const modelRequest = (
  request: TerminalRequest,
  balances: Map<string, number>,
  events: RecordedEvent[]
): string | null => {
  switch (request.type) {
    case 'open': {
      return isValidSize(request.size) ? modelOpen(request.session, balances, events) : 'Invalid terminal size';
    }
    case 'resize': {
      return isValidSize(request.size) ? modelResize(request.session, balances) : 'Invalid terminal size';
    }
    case 'input': {
      return modelActiveSession(request, balances, events);
    }
    case 'credit': {
      return modelActiveSession(request, balances, events);
    }
    case 'close': {
      return modelActiveSession(request, balances, events);
    }
  }
};

const captureError = (operation: () => void): string | null => {
  try {
    operation();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'non-error throw';
  }
};

test('generated replay requests preserve credit and closed-session invariants', () => {
  fc.assert(
    fc.property(fc.array(requestArbitrary, {minLength: 1, maxLength: 24}), (requests) => {
      const host = replayHost();
      const actualEvents: RecordedEvent[] = [];
      host.subscribe((event) => {
        if (event.type === 'data')
          actualEvents.push({type: 'data', session: event.session, length: event.bytes.length});
        else actualEvents.push({type: 'exit', session: event.session, code: event.code});
      });
      const balances = new Map<string, number>();
      const expectedEvents: RecordedEvent[] = [];

      for (const request of requests) {
        const previousCount = actualEvents.length;
        const availableBefore = request.type === 'open' ? WINDOW_BYTES : balances.get(request.session);
        const expectedError = modelRequest(request, balances, expectedEvents);
        const actualError = captureError(() => host.send(request));
        expect(actualError).toBe(expectedError);
        expect(actualEvents).toEqual(expectedEvents);
        for (const event of actualEvents.slice(previousCount)) {
          if (event.type === 'data') {
            expect(availableBefore).toBeDefined();
            expect(event.length).toBeLessThanOrEqual(availableBefore ?? 0);
          }
        }
        expect([...balances.values()].every((balance) => balance >= 0 && balance <= WINDOW_BYTES)).toBe(true);
        expect(balances.size).toBeLessThanOrEqual(2);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
