/** @file Fast-check properties for terminal output offsets and restore ordering. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {utf8ByteLength} from '@shared/utf8-byte-length';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {acceptedOffsetTotal} from '../testUtils/accepted-offset-total';

const PROPERTY_SEED = 3_162_026;
const noop = () => {};
const PROPERTY_OPTIONS = {numRuns: fastCheckRunCount(), seed: PROPERTY_SEED} as const;
const utf16String = fc
  .array(fc.integer({min: 0, max: 65_535}), {maxLength: 80})
  .map((units) => units.map((unit) => String.fromCodePoint(unit)).join(''));
const arbitraryString = fc.oneof(fc.string(), utf16String);

function createFixture() {
  const writes: Array<{data: string; done: () => void}> = [];
  let render = noop;
  // SAFETY: The terminal presentation adapter only reads and writes this double's style.opacity.
  const element = {style: {opacity: ''}} as HTMLElement;
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, callback) {
      writes.push({data, done: callback});
    },
    refresh() {},
    onRender(listener) {
      render = listener;
      return {
        dispose() {
          render = () => {};
        }
      };
    }
  };
  return {writes, element, terminal, paint: () => render()};
}

function hasOrderedAcknowledgements(values: number[]): boolean {
  return values.every((value, index) => index === 0 || values[index - 1] <= value);
}

function areAcknowledgementsWithinProgress(values: number[], completed: number, received: number): boolean {
  return values.every((value) => value <= completed && value <= received);
}

function hasRenderedRestoreTarget(target: number | undefined, completed: number, rendered: boolean): boolean {
  return target !== undefined && completed >= target && rendered;
}

test('UTF-8 byte length matches Node for arbitrary Unicode and UTF-16 strings', () => {
  void fc.assert(
    fc.property(arbitraryString, (value) => {
      expect(utf8ByteLength(value)).toBe(Buffer.byteLength(value, 'utf8'));
    }),
    PROPERTY_OPTIONS
  );
});

test('random parser completions acknowledge only completed cumulative source offsets', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbitraryString, {minLength: 1, maxLength: 40}), async (chunks) => {
      const output = new TerminalOutput();
      const fixture = createFixture();
      const acknowledged: number[] = [];
      output.attach(fixture.terminal, fixture.element);
      let totalBytes = 0;
      for (const chunk of chunks) {
        totalBytes += Buffer.byteLength(chunk, 'utf8');
        const sourceBytes = acceptedOffsetTotal(output.recordReceivedBytes(chunk));
        output.write({
          data: chunk,
          acknowledge: (bytes) => acknowledged.push(bytes),
          source: {kind: 'offset', bytes: sourceBytes}
        });
      }
      let completedBytes = 0;
      for (const write of fixture.writes) {
        completedBytes += Buffer.byteLength(write.data, 'utf8');
        write.done();
        await Promise.resolve();
        expect(acknowledged.every((bytes, index) => index === 0 || acknowledged[index - 1] <= bytes)).toBe(true);
        expect(acknowledged.every((bytes) => bytes <= completedBytes && bytes <= totalBytes)).toBe(true);
      }
      expect(acknowledged.at(-1)).toBe(totalBytes);
      output.close();
    }),
    PROPERTY_OPTIONS
  );
});

const RESTORE_OPERATIONS = [
  'write',
  'complete',
  'hide',
  'show',
  'barrier',
  'paint',
  'timeout',
  'detach',
  'attach',
  'close'
] as const;
type RestoreOperation = {kind: (typeof RESTORE_OPERATIONS)[number]; data: string};
type RestoreAction = (step: RestoreOperation) => void;

async function runRestoreSequence(steps: RestoreOperation[]) {
  let expire: (() => void) | undefined;
  const schedule = (callback: () => void) => {
    let pending = true;
    expire = () => {
      if (pending) callback();
    };
    return () => {
      pending = false;
    };
  };
  const output = new TerminalOutput(schedule);
  const fixture = createFixture();
  const acknowledgements: number[] = [];
  output.attach(fixture.terminal, fixture.element);
  let token = 0;
  let received = 0;
  let completed = 0;
  let target: number | undefined;
  let hidden = false;
  let closed = false;
  let timedOut = false;
  let renderedAfterTarget = false;
  let parserIndex = 0;
  let isAttached = true;
  let waiting = false;
  const pending: number[] = [];

  const actions: Record<(typeof RESTORE_OPERATIONS)[number], RestoreAction> = {
    write: (step) => {
      if (closed) return;
      received = acceptedOffsetTotal(output.recordReceivedBytes(step.data));
      pending.push(received);
      output.write({
        data: step.data,
        acknowledge: (bytes) => acknowledgements.push(bytes),
        source: {kind: 'offset', bytes: received}
      });
    },
    complete: () => {
      if (pending.length === 0 || parserIndex >= fixture.writes.length) return;
      const nextCompleted = pending.shift();
      if (closed) {
        fixture.writes[parserIndex]?.done();
        parserIndex++;
        return;
      }
      if (nextCompleted !== undefined) completed = nextCompleted;
      fixture.writes[parserIndex]?.done();
      parserIndex++;
    },
    hide: () => {
      if (closed) return;
      hidden = true;
      waiting = false;
      target = undefined;
      output.updateVisibility(false, () => {});
    },
    show: () => {
      if (closed) return;
      if (!hidden) return;
      hidden = false;
      waiting = true;
      timedOut = false;
      renderedAfterTarget = false;
      output.updateVisibility(true, (nextToken) => {
        token = nextToken;
      });
    },
    barrier: () => {
      if (closed) return;
      if (!waiting) return;
      target ??= received;
      output.barrier(token, received);
    },
    paint: () => {
      if (closed) {
        fixture.paint();
        return;
      }
      renderedAfterTarget ||= waiting && target !== undefined && completed >= target;
      fixture.paint();
    },
    timeout: () => {
      if (closed) return;
      if (!waiting || !expire) return;
      timedOut = true;
      expire();
      waiting = false;
    },
    detach: () => {
      output.detach();
      isAttached = false;
    },
    attach: () => {
      if (closed) return;
      output.attach(fixture.terminal, fixture.element);
      isAttached = true;
    },
    close: () => {
      if (closed) return;
      closed = true;
      output.close();
    }
  };

  const isRestoredFrameVisible = () => isAttached && waiting && !hidden && fixture.element.style.opacity === '';
  const assertCurrentState = () => {
    if (isRestoredFrameVisible()) {
      expect(timedOut || hasRenderedRestoreTarget(target, completed, renderedAfterTarget)).toBe(true);
    }
    expect(hasOrderedAcknowledgements(acknowledgements)).toBe(true);
    expect(areAcknowledgementsWithinProgress(acknowledgements, completed, received)).toBe(true);
  };

  for (const step of steps) {
    actions[step.kind](step);
    await Promise.resolve();
    assertCurrentState();
  }
  const acknowledgementsBeforeClose = acknowledgements.length;
  output.close();
  for (const write of fixture.writes) write.done();
  await Promise.resolve();
  expect(acknowledgements.length).toBe(acknowledgementsBeforeClose);
}

test('generated hide, fence, parse, paint and close sequences obey restore ordering', async () => {
  const operations = fc.array(fc.record({kind: fc.constantFrom(...RESTORE_OPERATIONS), data: arbitraryString}), {
    minLength: 1,
    maxLength: 80
  });
  await fc.assert(
    fc.asyncProperty(operations, (steps) => runRestoreSequence(steps)),
    PROPERTY_OPTIONS
  );
});
