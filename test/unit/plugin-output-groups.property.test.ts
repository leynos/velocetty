/** @file Checks cumulative plugin-source progress against generated ordered parser interleavings. */
import {expect, test} from 'bun:test';
import {requiredAt} from '../testUtils/required-at';
import fc from 'fast-check';
import type {Middleware} from 'redux';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {fixture, isOutput} from '../testUtils/plugin-output-fixture';

const sourceStep = fc.record({
  kind: fc.constant('source' as const),
  prefixes: fc.array(fc.string({maxLength: 10}), {maxLength: 3}),
  fragments: fc.array(fc.integer({min: 1, max: 32}), {minLength: 1, maxLength: 5})
});
const parseStep = fc.record({kind: fc.constant('parse' as const), count: fc.integer({min: 0, max: 12})});
const syntheticStep = fc.record({kind: fc.constant('synthetic' as const), count: fc.integer({min: 1, max: 3})});
const stepArbitrary = fc.oneof(sourceStep, parseStep, syntheticStep);
const stepsArbitrary = fc.array(stepArbitrary, {minLength: 1, maxLength: 100});
type Step = typeof stepArbitrary extends fc.Arbitrary<infer Value> ? Value : never;

class ProgressModel {
  private parts: string[] | undefined;
  private readonly f;
  private readonly groups: Array<{offset: number; pending: number}> = [];
  private readonly owners: Array<number | undefined> = [];
  private parsed = 0;
  private completed = 0;

  constructor() {
    const plugin: Middleware = () => (next) => (action) => {
      if (!isOutput(action) || this.parts === undefined) return next(action);
      for (const data of this.parts) next({type: action.type, uid: action.uid, data, now: action.now});
      return action;
    };
    this.f = fixture(plugin);
  }
  private check(): void {
    this.f.flush();
    let expected = 0;
    for (const group of this.groups) {
      if (group.pending > 0) break;
      expected = group.offset;
    }
    this.completed = expected;
    expect(this.f.acknowledgements.every((offset) => offset <= this.completed)).toBe(true);
    expect(this.f.acknowledgements.at(-1) ?? 0).toBe(this.completed);
  }
  private parse(count: number): void {
    for (let index = 0; index < count && this.parsed < this.f.writes.length; index++) {
      const owner = this.owners[this.parsed];
      if (owner !== undefined) requiredAt(this.groups, owner).pending--;
      requiredAt(this.f.writes, this.parsed++).parsed();
      this.check();
    }
  }
  private source(step: Extract<Step, {kind: 'source'}>): void {
    const fragments = step.fragments.map((size) => '€'.repeat(size));
    this.parts = [...step.prefixes.map((text) => '+' + text), ...fragments];
    const count = this.parts.length;
    const source = this.f.source(fragments.join(''));
    const owner = this.groups.length;
    this.groups.push({offset: source.offset, pending: count});
    for (let index = 0; index < count; index++) this.owners.push(owner);
    this.f.store.dispatch(source.action);
    this.parts = undefined;
  }
  private synthetic(count: number): void {
    for (let index = 0; index < count; index++) {
      this.owners.push(undefined);
      this.f.store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'synthetic', now: 1});
    }
  }
  step(step: Step): void {
    if (step.kind === 'source') this.source(step);
    else if (step.kind === 'synthetic') this.synthetic(step.count);
    else this.parse(step.count);
    this.check();
  }
  finish(): void {
    this.parse(this.f.writes.length);
    expect(this.completed).toBe(this.groups.at(-1)?.offset ?? 0);
    this.f.close();
  }
}

function runSteps(steps: Step[]): void {
  const model = new ProgressModel();
  for (const step of steps) model.step(step);
  model.finish();
}

test('generated source, synthetic prefix, fragment and parse interleavings acknowledge only complete invocations', () => {
  fc.assert(fc.property(stepsArbitrary, runSteps), {numRuns: fastCheckRunCount(), seed: 3_165_034});
}, 30_000);
