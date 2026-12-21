/** @file Source byte acknowledgements across installed plugin middleware. */
import {expect, test} from 'bun:test';
import {applyMiddleware, legacy_createStore as createStore, type Middleware} from 'redux';
import {withOutputMetadata, preserveOutputMetadata} from '../../lib/store/plugin-output-metadata';
import {SessionOutputFlow} from '../../app/session-output-flow';
import {TerminalOutput, type OutputTerminal, utf8ByteLength, isOutputByteOffset} from '../../lib/utils/terminal-output';
import {isObject} from '@shared/types/guards';

const isOutput = (action: unknown): action is {type: string; uid: string; data: string; now: number} => {
  if (!isObject(action)) return false;
  return 'type' in action && action.type === 'SESSION_PTY_DATA' && 'data' in action && typeof action.data === 'string';
};

test('rebuilt plugin output acknowledges all 540000 UTF-8 bytes and resumes the PTY', async () => {
  const pauses: boolean[] = [];
  const flow = new SessionOutputFlow((paused) => pauses.push(paused));
  const output = new TerminalOutput();
  const parse: (() => void)[] = [];
  const terminal: OutputTerminal = {
    rows: 24,
    write(_data, done) {
      parse.push(done);
    },
    refresh() {},
    onRender() {
      return {dispose() {}};
    }
  };
  // SAFETY: TerminalOutput only uses the style.opacity property on this double.
  output.attach(terminal, {style: {opacity: ''}} as HTMLElement);
  const acknowledgements: number[] = [];
  const forwarded: unknown[] = [];
  const plugin: Middleware = (store) => (next) => (action) => {
    if (!isOutput(action) || action.data === 'synthetic') return next(action);
    // Nested dispatch owns a separate plugin-chain invocation and no source bytes.
    store.dispatch({type: 'SESSION_PTY_DATA', uid: action.uid, data: 'synthetic', now: action.now});
    return next({type: action.type, uid: action.uid, data: `${action.data}!`, now: action.now});
  };
  const decorate: Middleware = () => (next) => (action) =>
    isOutput(action) ? next({...action, data: `${action.data}?`}) : next(action);
  const plugins: Middleware = (store) => (next) => plugin(store)(decorate(store)(next));
  const writer: Middleware = () => (next) => (action) => {
    forwarded.push(action);
    if (isOutput(action)) {
      const bytes = 'outputBytes' in action && isOutputByteOffset(action.outputBytes) ? action.outputBytes : null;
      output.write(
        action.data,
        (value) => {
          acknowledgements.push(value);
          flow.acknowledge(value);
        },
        bytes
      );
    }
    return next(action);
  };
  const store = createStore((state = 0) => state, applyMiddleware(withOutputMetadata(plugins), writer));
  const data = '€'.repeat(180_000);
  const bytes = output.recordReceivedBytes(data);
  expect(bytes).toBe(540_000);
  expect(bytes).toBe(utf8ByteLength(data));
  flow.recordProduced(bytes);
  expect(pauses).toEqual([true]);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data, now: 1, outputBytes: bytes});
  expect(forwarded).toHaveLength(2);
  expect(forwarded[0]).not.toHaveProperty('outputBytes');
  expect(forwarded[1]).toHaveProperty('outputBytes', 540_000);
  expect(forwarded[1]).toHaveProperty('data', `${data}!?`);
  parse[0]();
  await Promise.resolve();
  expect(acknowledgements).toEqual([]);
  expect(pauses).toEqual([true]);
  parse[1]();
  await Promise.resolve();
  expect(acknowledgements).toEqual([540_000]);
  expect(pauses).toEqual([true, false]);
  output.close();
  flow.close();
});

test('delayed forwarding retains each invocation offset independently', async () => {
  const forwarded: unknown[] = [];
  const next = (action: unknown) => forwarded.push(action);
  const first = preserveOutputMetadata({type: 'SESSION_PTY_DATA', uid: 'session', outputBytes: 12}, next);
  const second = preserveOutputMetadata({type: 'SESSION_PTY_DATA', uid: 'session', outputBytes: 24}, next);
  await Promise.resolve();
  first({type: 'SESSION_PTY_DATA', uid: 'session', data: 'first', now: 1});
  second({type: 'SESSION_PTY_DATA', uid: 'session', data: 'second', now: 2});
  expect(forwarded[0]).toHaveProperty('outputBytes', 12);
  expect(forwarded[1]).toHaveProperty('outputBytes', 24);
  first({type: 'SESSION_PTY_DATA', uid: 'session', data: 'additional synthetic write', now: 3});
  expect(forwarded[2]).not.toHaveProperty('outputBytes');
});

test('strips duplicate and wrong-session offsets while retaining the original action identity', () => {
  const source = {type: 'SESSION_PTY_DATA', uid: 'session', data: 'source', now: 1, outputBytes: 12};
  const forwarded: unknown[] = [];
  const next = preserveOutputMetadata(source, (action) => forwarded.push(action));
  next({...source, uid: 'other'});
  expect(forwarded[0]).not.toHaveProperty('outputBytes');
  next(source);
  expect(forwarded[1]).toBe(source);
  next({...source, data: 'duplicate'});
  expect(forwarded[2]).not.toHaveProperty('outputBytes');
});

test('byte counts agree with the transport for UTF-8 and lone surrogates', () => {
  for (const text of ['', 'ascii', 'é', '漢字', '😀', '\uD83D', '\uDE00', 'é😀\x1B[0m']) {
    expect(utf8ByteLength(text)).toBe(Buffer.byteLength(text, 'utf8'));
  }
});

test('accepts only safe non-negative plugin byte offsets', () => {
  for (const value of [-1, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '12', null, undefined]) {
    expect(isOutputByteOffset(value)).toBe(false);
  }
  for (const value of [0, 12, Number.MAX_SAFE_INTEGER]) expect(isOutputByteOffset(value)).toBe(true);
});
