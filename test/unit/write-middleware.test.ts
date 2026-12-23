/** @file Injected parser acknowledgements at the Redux write boundary. */
import {expect, test} from 'bun:test';
import {createWriteMiddleware} from '../../lib/store/write-middleware';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {legacy_createStore as createStore, applyMiddleware, type Middleware} from 'redux';
import {isObject} from '@shared/types/guards';
import {OutputWriteDiagnostics} from '../../lib/utils/output-write-diagnostics';
import {trackPluginOutputGroups} from '../../lib/store/plugin-output-metadata';

const noop = () => {};
const passthroughPlugin: Middleware = () => (next) => (action) => next(action);
const rebuildingPlugin: Middleware = () => (next) => (action) => {
  if (!isObject(action) || !('type' in action) || action.type !== 'SESSION_PTY_DATA') return next(action);
  return next({type: action.type, uid: 'session', data: 'decorated', now: 1, outputBytes: -1});
};

test('sends cumulative acknowledgements only after parser completion and ignores unknown synthetic sessions', async () => {
  const allocated: string[] = [];
  const outputs = new OutputRegistry((uid) => {
    allocated.push(uid);
    return new TerminalOutput();
  });
  const output = outputs.ensureSession('session');
  expect(allocated).toEqual(['session']);
  let parsed = noop;
  const writes: string[] = [];
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, done) {
      writes.push(data);
      parsed = done;
    },
    refresh() {},
    onRender() {
      return {dispose() {}};
    }
  };
  // SAFETY: The output presentation adapter only reads and writes style.opacity.
  output.attach(terminal, {style: {opacity: ''}} as HTMLElement);
  const acknowledgements: [string, number][] = [];
  const middleware = createWriteMiddleware({
    outputs,
    acknowledge: (uid, bytes) => acknowledgements.push([uid, bytes]),
    diagnostics: {rejectOutputOffset: noop}
  });
  const store = createStore((state = 0) => state, applyMiddleware(middleware));
  const bytes = output.recordReceivedBytes('é');
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'decorated', now: 1, outputBytes: bytes});
  expect(writes).toEqual(['decorated']);
  expect(acknowledgements).toEqual([]);
  parsed();
  await Promise.resolve();
  expect(acknowledgements).toEqual([['session', 2]]);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'invalid', now: 1, outputBytes: -1});
  expect(writes).toEqual(['decorated', 'invalid']);
  parsed();
  await Promise.resolve();
  expect(acknowledgements).toEqual([['session', 2]]);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'unknown', data: 'synthetic', now: 1});
  expect(outputs.lookup('unknown')).toBeUndefined();
  outputs.closeAll();
});

test('invalid plugin offsets retain ordered writes without acknowledgements and warn without content', async () => {
  let now = 0;
  const warnings: unknown[] = [];
  const diagnostics = new OutputWriteDiagnostics({now: () => now, warn: (event) => warnings.push(event)});
  const outputs = new OutputRegistry();
  const output = outputs.ensureSession('untrusted-plugin-label');
  const writes: string[] = [];
  // SAFETY: The presentation adapter only accesses opacity on this DOM fixture.
  output.attach(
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
  const acknowledgements: number[] = [];
  const writer = createWriteMiddleware({
    outputs,
    acknowledge: (_uid, bytes) => acknowledgements.push(bytes),
    diagnostics
  });
  const store = createStore(
    (state = 0) => state,
    applyMiddleware(trackPluginOutputGroups(passthroughPlugin, outputs), writer)
  );
  for (const [index, outputBytes] of [
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    'secret-offset'
  ].entries()) {
    store.dispatch({
      type: 'SESSION_PTY_DATA',
      uid: 'untrusted-plugin-label',
      data: `durable-${index}`,
      now: 1,
      outputBytes
    });
  }
  await Promise.resolve();
  expect(writes).toEqual(['durable-0', 'durable-1', 'durable-2', 'durable-3', 'durable-4']);
  expect(acknowledgements).toEqual([]);
  expect(warnings).toEqual([{category: 'invalid-output-offset'}]);
  now = 1000;
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'untrusted-plugin-label', data: 'last', now: 1, outputBytes: -1});
  expect(warnings).toEqual([{category: 'invalid-output-offset'}, {category: 'invalid-output-offset'}]);
  const serializedWarnings = JSON.stringify(warnings);
  expect(serializedWarnings).not.toContain('untrusted-plugin-label');
  expect(serializedWarnings).not.toContain('secret-offset');
  expect(writes.at(-1)).toBe('last');
  outputs.closeAll();
});

test('source offsets survive plugin rebuilding before the real writer validates them', () => {
  const tasks: Array<() => void> = [];
  const output = new TerminalOutput(undefined, {scheduleAcknowledgement: (task) => tasks.push(task)});
  const outputs = new OutputRegistry(() => output);
  outputs.ensureSession('session');
  const writes: string[] = [];
  // SAFETY: The presentation adapter only accesses opacity on this DOM fixture.
  output.attach(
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
  const acknowledgements: number[] = [];
  const rejections: boolean[] = [];

  const writer = createWriteMiddleware({
    outputs,
    acknowledge: (_uid, bytes) => acknowledgements.push(bytes),
    diagnostics: {rejectOutputOffset: () => rejections.push(true)}
  });
  const store = createStore(
    (state = 0) => state,
    applyMiddleware(trackPluginOutputGroups(rebuildingPlugin, outputs), writer)
  );
  const bytes = outputs.reserveSourceBytes('session', 'é😀');
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'é😀', now: 1, outputBytes: bytes});
  while (tasks.length > 0) tasks.shift()?.();
  expect(writes).toEqual(['decorated']);
  expect(acknowledgements).toEqual([6]);
  expect(rejections).toEqual([]);
  outputs.closeAll();
});
