/** @file Ordered PTY recovery when a plugin throws or rejects while forwarding output. */
import {expect, test} from 'bun:test';
import type {Middleware} from 'redux';
import {OUTPUT_HIGH_WATER_BYTES} from '../../app/session-output-flow';
import {OutputWriteDiagnostics} from '../../lib/utils/output-write-diagnostics';
import {fixture, isOutput} from '../testUtils/plugin-output-fixture';

type Failure = 'throw' | 'reject';
const fault = new Error('plugin failed');

function failingOnce(failure: Failure, forwarded: string[]) {
  const rejection = Promise.withResolvers<void>();
  let forwardLate: () => void;
  let first = true;
  const plugin: Middleware = () => (next) => (action) => {
    if (!first || !isOutput(action)) return next(action);
    first = false;
    forwardLate = () => next({...action, data: 'late'});
    for (const data of forwarded) next({...action, data});
    if (failure === 'throw') throw fault;
    return rejection.promise;
  };
  const f = fixture(plugin);
  const source = f.source('x'.repeat(OUTPUT_HIGH_WATER_BYTES));
  f.hideAndRestore(source.offset);
  const dispatch = () => f.store.dispatch(source.action);
  if (failure === 'throw') expect(dispatch).toThrow(fault);
  else expect(Object.is(dispatch(), rejection.promise)).toBe(true);
  return {
    ...f,
    forwardLate: () => forwardLate(),
    offset: source.offset,
    async finish() {
      if (failure === 'reject') {
        rejection.reject(fault);
        await expect(rejection.promise).rejects.toBe(fault);
      }
      f.flush();
    }
  };
}

for (const failure of ['throw', 'reject'] as const) {
  test(`retaining next after a ${failure} cannot submit more terminal writes`, async () => {
    const f = failingOnce(failure, ['prefix']);
    await f.finish();
    f.forwardLate();
    expect(f.writes.map(({data}) => data)).toEqual(['prefix']);
    expect(f.acknowledgements).toEqual([]);
    f.writes[0].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([f.offset]);
    f.forwardLate();
    f.flush();
    expect(f.writes.map(({data}) => data)).toEqual(['prefix']);
    expect(f.acknowledgements).toEqual([f.offset]);
    f.close();
  });

  test(`a ${failure} after forwarding waits for every write, then releases the PTY in order`, async () => {
    const f = failingOnce(failure, ['prefix', 'body']);
    expect(f.writes.map(({data}) => data)).toEqual(['prefix', 'body']);
    f.writes[0].parsed();
    await f.finish();
    expect(f.acknowledgements).toEqual([]);
    const later = f.source('later');
    f.store.dispatch(later.action);
    expect(f.writes.map(({data}) => data)).toEqual(['prefix', 'body', 'later']);
    f.writes[2].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([]);
    expect(f.pauses).toEqual([true]);
    f.writes[1].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([later.offset]);
    expect(f.pauses).toEqual([true, false]);
    f.paint();
    expect(f.element.style.opacity).toBe('');
    f.close();
  });

  test(`a ${failure} before forwarding cannot strand a paused producer or bypass filtering`, async () => {
    const f = failingOnce(failure, []);
    expect(f.pauses).toEqual([true]);
    await f.finish();
    expect(f.writes).toEqual([]);
    expect(f.failures).toEqual(['failed']);
    expect(f.acknowledgements).toEqual([f.offset]);
    expect(f.pauses).toEqual([true, false]);
    const later = f.source('later');
    f.store.dispatch(later.action);
    f.writes[0].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([f.offset, later.offset]);
    f.close();
  });
}

test('rejection after parsing schedules recovery without another PTY write', async () => {
  const f = failingOnce('reject', ['body']);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  await f.finish();
  expect(f.acknowledgements).toEqual([f.offset]);
  expect(f.pauses).toEqual([true, false]);
  f.close();
});

test('rejection after close cannot release credit against a reused session', async () => {
  const f = failingOnce('reject', []);
  f.close();
  await f.finish();
  expect(f.acknowledgements).toEqual([]);
});

test('plugin failures emit content-free warnings independently of invalid offsets', () => {
  let now = 0;
  const warnings: unknown[] = [];
  const diagnostics = new OutputWriteDiagnostics({now: () => now, warn: (event) => warnings.push(event)});
  diagnostics.rejectOutputOffset();
  diagnostics.reportOffsetExhaustion();
  diagnostics.reportOffsetExhaustion();
  diagnostics.reportPluginFailure();
  now = 999;
  diagnostics.reportPluginFailure();
  now = 1000;
  diagnostics.reportPluginFailure();
  expect(warnings).toEqual([
    {category: 'invalid-output-offset'},
    {category: 'output-offset-exhausted', side: 'renderer'},
    {category: 'plugin-output-failed'},
    {category: 'plugin-output-failed'}
  ]);
});

test('an empty failed batch cannot leapfrog an earlier parser callback', () => {
  const plugin: Middleware = () => (next) => (action) => {
    if (isOutput(action) && action.data === 'fault') throw fault;
    return next(action);
  };
  const f = fixture(plugin);
  f.store.dispatch(f.source('first').action);
  const failed = f.source('fault');
  expect(() => f.store.dispatch(failed.action)).toThrow(fault);
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([failed.offset]);
  f.close();
});
