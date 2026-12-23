/** @file Real writer acknowledgement, backpressure and restore behaviour across plugin transforms. */
import {expect, test} from 'bun:test';
import type {Middleware} from 'redux';
import {readPluginOutputEnvelope} from '../../lib/store/plugin-output-envelope';
import {TerminalOutput} from '../../lib/utils/terminal-output';
import {fixture, isOutput, passthrough} from '../testUtils/plugin-output-fixture';

const noop = () => {};
type DispatchSentinel = {readonly kind: 'dispatch-result'};
const partsPlugin =
  (parts: string[], result: DispatchSentinel): Middleware =>
  () =>
  (next) =>
  (action) => {
    if (!isOutput(action)) return next(action);
    for (const data of parts) next({type: action.type, uid: action.uid, data, now: action.now});
    return result;
  };

for (const parts of [
  ['synthetic prefix', 'transformed source'],
  ['first fragment', 'middle fragment', 'last fragment']
]) {
  test(`source progress waits for all ${parts.length} same-session writes`, () => {
    const sentinel = {kind: 'dispatch-result'} as const;
    const f = fixture(partsPlugin(parts, sentinel));
    const {action, offset} = f.source('€'.repeat(180_000));
    f.hideAndRestore(offset);
    expect(Object.is(f.store.dispatch(action), sentinel)).toBe(true);
    expect(f.writes.map((write) => write.data)).toEqual(parts);
    expect(f.tasks).toEqual([]);
    expect(f.pauses).toEqual([true]);
    for (const write of f.writes.slice(0, -1)) {
      write.parsed();
      f.flush();
      f.paint();
      expect(f.acknowledgements).toEqual([]);
      expect(f.pauses).toEqual([true]);
      expect(f.element.style.opacity).toBe('0');
    }
    f.writes.at(-1)?.parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([540_000]);
    expect(f.pauses).toEqual([true, false]);
    expect(f.element.style.opacity).toBe('0');
    f.paint();
    expect(f.element.style.opacity).toBe('');
    f.close();
  });
}

test('Promise settlement and the last parse are both required without changing the returned Promise', async () => {
  const completion = Promise.withResolvers<string>();
  const plugin: Middleware = () => (next) => (action) => {
    if (!isOutput(action)) return next(action);
    next({...action, data: 'first'});
    next({...action, data: 'last'});
    return completion.promise;
  };
  const f = fixture(plugin);
  const {action, offset} = f.source('€'.repeat(180_000));
  f.hideAndRestore(offset);
  expect(Object.is(f.store.dispatch(action), completion.promise)).toBe(true);
  for (const write of f.writes) write.parsed();
  f.flush();
  f.paint();
  expect(f.tasks).toEqual([]);
  expect(f.acknowledgements).toEqual([]);
  expect(f.pauses).toEqual([true]);
  expect(f.element.style.opacity).toBe('0');
  completion.resolve('plugin result');
  expect(await completion.promise).toBe('plugin result');
  f.flush();
  expect(f.acknowledgements).toEqual([offset]);
  expect(f.pauses).toEqual([true, false]);
  f.paint();
  expect(f.element.style.opacity).toBe('');
  f.close();
});

test('a delayed rebuilt burst blocks later source groups until every earlier write parses', async () => {
  let delayed = noop;
  let first = true;
  const plugin: Middleware = () => (next) => (action) => {
    if (!isOutput(action)) return next(action);
    if (!first) return next({...action, data: 'later batch'});
    first = false;
    delayed = () => {
      next({type: action.type, uid: action.uid, data: 'delayed prefix', now: action.now});
      next({type: action.type, uid: action.uid, data: 'delayed end', now: action.now});
    };
    return 'deferred';
  };
  const f = fixture(plugin);
  f.store.dispatch(f.source('first').action);
  const second = f.source('second');
  f.store.dispatch(second.action);
  f.hideAndRestore(second.offset);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  await Promise.resolve();
  delayed();
  expect(f.writes.map((write) => write.data)).toEqual(['later batch', 'delayed prefix', 'delayed end']);
  f.writes[1].parsed();
  f.flush();
  f.paint();
  expect(f.acknowledgements).toEqual([]);
  expect(f.element.style.opacity).toBe('0');
  f.writes[2].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([second.offset]);
  f.paint();
  expect(f.element.style.opacity).toBe('');
  f.close();
});

const nestedDispatch: Middleware = (store) => (next) => (action) => {
  if (!isOutput(action) || action.data === 'synthetic') return next(action);
  store.dispatch({type: action.type, uid: action.uid, data: 'synthetic', now: action.now});
  return next({...action, data: 'rebuilt source'});
};

test('nested and returned-action synthetic dispatches never acquire source bytes or retained group metadata', () => {
  const f = fixture(nestedDispatch);
  const source = f.source('source');
  const returned = f.store.dispatch(source.action);
  expect(returned).not.toHaveProperty('outputBytes');
  expect(readPluginOutputEnvelope(returned)).toBeUndefined();
  expect(f.sourceOffsets).toEqual([undefined, source.offset]);
  expect(f.writes.map((write) => write.data)).toEqual(['synthetic', 'rebuilt source']);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  f.writes[1].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([source.offset]);
  f.store.dispatch({...returned, data: 'synthetic'});
  f.writes[2].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([source.offset]);
  f.close();
});

const mutateMetadata: Middleware = () => (next) => (action) => {
  if (!isOutput(action)) return next(action);
  Object.assign(action, {uid: 'other', outputBytes: 999_999});
  return next({...action, uid: 'session', data: 'rebuilt'});
};

test('mutating a source action cannot change its captured session or byte offset', () => {
  const f = fixture(mutateMetadata);
  const source = f.source('é😀');
  f.store.dispatch(source.action);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([6]);
  f.close();
});

for (const failure of ['throw', 'reject'] as const) {
  test(`a plugin ${failure} cannot acknowledge parsed output or let a newer group bypass it`, async () => {
    const rejection = Promise.withResolvers<void>();
    let first = true;
    const plugin: Middleware = () => (next) => (action) => {
      const result = next(action);
      if (!first) return result;
      first = false;
      if (failure === 'throw') throw new Error('plugin failed');
      return rejection.promise;
    };
    const f = fixture(plugin);
    const source = f.source('failed source');
    if (failure === 'throw') expect(() => f.store.dispatch(source.action)).toThrow('plugin failed');
    else f.store.dispatch(source.action);
    f.writes[0].parsed();
    if (failure === 'reject') {
      rejection.reject(new Error('plugin failed'));
      await rejection.promise.catch(noop);
    }
    f.store.dispatch(f.source('newer source').action);
    f.writes[1].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([]);
    f.close();
    f.flush();
    expect(f.acknowledgements).toEqual([]);
  });
}

test('late forwarding after session closure cannot write to or acknowledge a reused UID', () => {
  let delayed = noop;
  const plugin: Middleware = () => (next) => (action) => {
    delayed = () => next(action);
    return 'deferred';
  };
  const f = fixture(plugin);
  f.store.dispatch(f.source('old session').action);
  f.outputs.close('session');
  const replacement = new TerminalOutput();
  const writes: string[] = [];
  // SAFETY: The surface adapter only accesses style.opacity on this DOM fixture.
  replacement.attach(
    {
      rows: 1,
      write(data, done) {
        writes.push(data);
        done();
      },
      refresh: noop,
      onRender() {
        return {dispose: noop};
      }
    },
    {style: {opacity: ''}} as HTMLElement
  );
  f.replace(replacement);
  replacement.recordReceivedBytes('new session has more reserved data');
  delayed();
  f.flush();
  expect(writes).toEqual([]);
  expect(f.acknowledgements).toEqual([]);
  replacement.close();
  f.close();
});

test('wrong-session next writes cannot carry the source offset or allocate a handle', () => {
  const returned: unknown[] = [];
  const plugin: Middleware = () => (next) => (action) => {
    if (!isOutput(action)) return next(action);
    returned.push(next({...action, uid: 'other', data: 'wrong pane'}));
    return next({...action, data: 'right pane'});
  };
  const f = fixture(plugin);
  const source = f.source('source');
  f.store.dispatch(source.action);
  expect(returned[0]).not.toHaveProperty('outputBytes');
  expect(readPluginOutputEnvelope(returned[0])).toBeUndefined();
  expect(f.sourceOffsets).toEqual([undefined, source.offset]);
  expect(f.outputs.lookup('other')).toBeUndefined();
  expect(f.writes.map((write) => write.data)).toEqual(['right pane']);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([source.offset]);
  f.close();
});

test('many small writes schedule no drain before parsing and one ACK per parser slice', () => {
  const f = fixture();
  for (let index = 0; index < 2048; index++) f.store.dispatch(f.source('x').action);
  f.hideAndRestore(2048);
  expect(f.tasks).toEqual([]);
  for (const write of f.writes.slice(0, 1024)) write.parsed();
  expect(f.tasks).toHaveLength(1);
  f.flush();
  expect(f.acknowledgements).toEqual([1024]);
  f.paint();
  expect(f.element.style.opacity).toBe('0');
  for (const write of f.writes.slice(1024)) write.parsed();
  expect(f.tasks).toHaveLength(1);
  f.flush();
  expect(f.acknowledgements).toEqual([1024, 2048]);
  f.paint();
  expect(f.element.style.opacity).toBe('');
  f.close();
});

test('frozen returned actions cannot retain a reusable group on synthetic redispatch', () => {
  const f = fixture(passthrough, {freezeWrites: true});
  const returned = f.store.dispatch(f.source('source').action);
  expect(Object.isFrozen(returned)).toBe(true);
  expect(readPluginOutputEnvelope(returned)).toBeUndefined();
  f.store.dispatch(returned);
  expect(f.sourceOffsets).toEqual([6, undefined]);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([6]);
  f.writes[1].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([6]);
  f.close();
});

test('grouped startup writes retain parser completion while waiting for attachment', () => {
  const f = fixture(partsPlugin(['first', 'last'], {kind: 'dispatch-result'}), {attach: false});
  const source = f.source('startup');
  f.store.dispatch(source.action);
  expect(f.writes).toEqual([]);
  f.attach();
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  f.writes[1].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([source.offset]);
  f.close();
});

for (const attach of [false, true]) {
  test(`an unchanged 600,000-byte source waits for parsing with initial attachment ${attach}`, () => {
    const f = fixture(passthrough, {attach});
    f.store.dispatch(f.source('€'.repeat(200_000)).action);
    f.flush();
    expect(f.acknowledgements).toEqual([]);
    if (!attach) {
      expect(f.writes).toEqual([]);
      f.attach();
    }
    f.flush();
    expect(f.acknowledgements).toEqual([]);
    expect(f.pauses).toEqual([true]);
    f.writes[0].parsed();
    f.flush();
    expect(f.acknowledgements).toEqual([600_000]);
    expect(f.pauses).toEqual([true, false]);
    f.close();
  });
}

test('a deferred plugin forward retains explicit envelope ownership until the last parse', async () => {
  const release = Promise.withResolvers<void>();
  const plugin: Middleware = () => (next) => async (action) => {
    if (!isOutput(action)) return next(action);
    next({...action, data: 'prefix'});
    await release.promise;
    return next(action);
  };
  const f = fixture(plugin);
  const {action, offset} = f.source('rest');
  const pending = f.store.dispatch(action);
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  release.resolve();
  await Promise.resolve(pending);
  f.flush();
  expect(f.acknowledgements).toEqual([]);
  expect(f.sourceOffsets).toEqual([offset, offset]);
  f.writes[1].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([offset]);
  f.close();
});
