/** @file Compares scheduled plugin acknowledgements with a contiguous-prefix model. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {OutputSourceQueue, type OutputSourceGroup} from '../../lib/utils/output-source-group';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {requiredAt} from '../testUtils/required-at';

type Invocation = {
  source: OutputSourceGroup;
  offset: number;
  settled: boolean;
  failed: boolean;
  writes: Array<{parsed: boolean; finish: () => void}>;
};

const operation = fc.record({
  kind: fc.constantFrom(...(['begin', 'write', 'parse', 'settle', 'fail', 'drain'] as const)),
  index: fc.nat(),
  fragment: fc.nat(),
  increment: fc.integer({min: 0, max: 8})
});
type Operation = typeof operation extends fc.Arbitrary<infer Value> ? Value : never;

function isBlocked(group: Invocation): boolean {
  if (group.writes.some((write) => !write.parsed)) return true;
  if (group.failed) return false;
  return !group.settled || group.writes.length === 0;
}

function finishFragment(group: Invocation, fragment: number): void {
  if (group.writes.length === 0) return;
  const write = requiredAt(group.writes, fragment % group.writes.length);
  write.parsed = true;
  write.finish();
}

class SourceModel {
  private readonly scheduled: Array<() => void> = [];
  private readonly actual: number[] = [];
  private readonly expected: number[] = [];
  private readonly pending: Invocation[] = [];
  private offset = 0;
  private closed = false;
  private readonly queue = new OutputSourceQueue(
    ({bytes, acknowledge}) => acknowledge(bytes),
    (run) => this.scheduled.push(run)
  );

  private begin(increment: number): void {
    this.offset += increment;
    const source = this.queue.begin(this.offset);
    expect(Boolean(source)).toBe(!this.closed && increment > 0);
    if (source) this.pending.push({source, offset: this.offset, settled: false, failed: false, writes: []});
  }

  private drain(): void {
    if (!this.closed) {
      const blocked = this.pending.findIndex(isBlocked);
      const count = blocked === -1 ? this.pending.length : blocked;
      const last = this.pending.splice(0, count).at(-1);
      if (last) this.expected.push(last.offset);
    }
    for (const run of this.scheduled.splice(0)) run();
  }

  private update(group: Invocation, {kind, fragment}: Operation): void {
    if (kind === 'write') {
      const finish = group.source.addWrite((bytes) => this.actual.push(bytes));
      expect(Boolean(finish)).toBe(!this.closed && !group.failed);
      if (finish) group.writes.push({parsed: false, finish});
    } else if (kind === 'parse') {
      finishFragment(group, fragment);
    } else if (kind === 'settle') {
      group.settled = true;
      group.source.settle();
    } else if (kind === 'fail') {
      group.failed = true;
      group.source.fail((bytes) => this.actual.push(bytes));
    }
  }

  close(): void {
    this.closed = true;
    this.queue.close();
    expect(this.actual).toEqual(this.expected);
  }

  step(action: Operation): void {
    if (action.kind === 'begin') this.begin(action.increment);
    else if (action.kind === 'drain') this.drain();
    else if (this.pending.length > 0) this.update(requiredAt(this.pending, action.index % this.pending.length), action);
    expect(this.actual).toEqual(this.expected);
  }
}

test('drains publish only the last contiguous completed offset and stop at closure', () => {
  const turns = fc.array(operation, {minLength: 1, maxLength: 100});
  fc.assert(
    fc.property(turns, fc.nat(), (steps, stop) => {
      const model = new SourceModel();
      const defaults = {index: 0, fragment: 0, increment: 1};
      for (const kind of ['begin', 'begin', 'write', 'settle', 'parse', 'drain'] as const) {
        model.step({...defaults, kind, index: 1});
      }
      for (const kind of ['write', 'settle', 'parse'] as const) model.step({...defaults, kind});
      for (const [index, action] of steps.entries()) {
        // Keep long interleavings common while varying where shutdown interrupts parser callbacks.
        if (index === stop % (steps.length * 2)) model.close();
        model.step(action);
      }
      model.step({...defaults, kind: 'drain'});
    }),
    {numRuns: fastCheckRunCount(), seed: 316_053}
  );
}, 30_000);
