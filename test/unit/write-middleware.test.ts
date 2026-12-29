/** @file Injected parser acknowledgements at the Redux write boundary. */
import {expect, test} from 'bun:test';
import {createWriteMiddleware, type OutputWiring} from '../../lib/store/write-middleware';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {legacy_createStore as createStore, applyMiddleware, type Middleware} from 'redux';
import {isObject} from '@shared/types/guards';
import {OutputWriteDiagnostics} from '../../lib/utils/output-write-diagnostics';
import {trackPluginOutputGroups} from '../../lib/store/plugin-output-metadata';
import {acceptedOffsetTotal} from '../testUtils/accepted-offset-total';

const noop = () => {};
const passthroughPlugin: Middleware = () => (next) => (action) => next(action);
const rebuildingPlugin: Middleware = () => (next) => (action) => {
  if (!isObject(action)) return next(action);
  if (!('type' in action)) return next(action);
  if (action.type !== 'SESSION_PTY_DATA') return next(action);
  return next({type: action.type, uid: 'session', data: 'decorated', now: 1, outputBytes: -1});
};

function attachWriterTerminal(output: TerminalOutput, immediate = false) {
  const writes: string[] = [];
  let parsed = noop;
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, done) {
      writes.push(data);
      parsed = done;
      if (immediate) done();
    },
    refresh: noop,
    onRender: () => ({dispose: noop})
  };
  // SAFETY: The output presentation adapter only reads and writes style.opacity.
  output.attach(terminal, {style: {opacity: ''}} as HTMLElement);
  return {writes, parse: () => parsed()};
}
function writerStore(
  wiring: OutputWiring,
  plugin: Middleware = passthroughPlugin,
  forward: Middleware = passthroughPlugin
) {
  return createStore(
    (state = 0) => state,
    applyMiddleware(trackPluginOutputGroups(plugin, wiring), forward, createWriteMiddleware(wiring))
  );
}
function dispatchInvalidOffsets(store: ReturnType<typeof writerStore>) {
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
}

test('sends cumulative acknowledgements only after parser completion and ignores unknown synthetic sessions', async () => {
  const allocated: string[] = [];
  const outputs = new OutputRegistry((uid) => {
    allocated.push(uid);
    return new TerminalOutput();
  });
  const output = outputs.ensureSession('session');
  expect(allocated).toEqual(['session']);
  const {writes, parse} = attachWriterTerminal(output);
  const acknowledgements: [string, number][] = [];
  const middleware = createWriteMiddleware({
    outputs,
    acknowledge: (uid, bytes) => acknowledgements.push([uid, bytes]),
    diagnostics: {reportPluginFailure: noop, rejectOutputOffset: noop, reportOffsetExhaustion: noop}
  });
  const store = createStore((state = 0) => state, applyMiddleware(middleware));
  const bytes = acceptedOffsetTotal(output.recordReceivedBytes('é'));
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'decorated', now: 1, outputBytes: bytes});
  expect(writes).toEqual(['decorated']);
  expect(acknowledgements).toEqual([]);
  parse();
  await Promise.resolve();
  expect(acknowledgements).toEqual([['session', 2]]);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'invalid', now: 1, outputBytes: -1});
  expect(writes).toEqual(['decorated', 'invalid']);
  parse();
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
  const {writes} = attachWriterTerminal(output, true);
  const acknowledgements: number[] = [];
  const store = writerStore({outputs, acknowledge: (_uid, bytes) => acknowledgements.push(bytes), diagnostics});
  dispatchInvalidOffsets(store);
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
  const {writes} = attachWriterTerminal(output, true);
  const acknowledgements: number[] = [];
  const rejections: boolean[] = [];

  const store = writerStore(
    {
      outputs,
      acknowledge: (_uid, bytes) => acknowledgements.push(bytes),
      diagnostics: {
        reportPluginFailure: noop,
        rejectOutputOffset: () => rejections.push(true),
        reportOffsetExhaustion: noop
      }
    },
    rebuildingPlugin
  );
  const bytes = acceptedOffsetTotal(outputs.reserveSourceBytes('session', 'é😀'));
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'é😀', now: 1, outputBytes: bytes});
  while (tasks.length > 0) tasks.shift()?.();
  expect(writes).toEqual(['decorated']);
  expect(acknowledgements).toEqual([6]);
  expect(rejections).toEqual([]);
  outputs.closeAll();
});

test('a deferred post-plugin envelope retains source ownership outside the original forwarding stack', async () => {
  let release = noop;
  const deferred: Middleware = () => (next) => (action) => {
    release = () => {
      next(action);
    };
    return 'held';
  };
  const output = new TerminalOutput();
  const outputs = new OutputRegistry(() => output);
  outputs.ensureSession('session');
  const terminal = attachWriterTerminal(output);
  const acknowledgements: number[] = [];
  const store = writerStore(
    {
      outputs,
      acknowledge: (_uid, bytes) => acknowledgements.push(bytes),
      diagnostics: {reportPluginFailure: noop, rejectOutputOffset: noop, reportOffsetExhaustion: noop}
    },
    passthroughPlugin,
    deferred
  );
  const offset = acceptedOffsetTotal(outputs.reserveSourceBytes('session', 'é😀'));
  const result: unknown = store.dispatch({
    type: 'SESSION_PTY_DATA',
    uid: 'session',
    data: 'é😀',
    now: 1,
    outputBytes: offset
  });
  expect(result).toBe('held');
  await Promise.resolve();
  expect(terminal.writes).toEqual([]);
  release();
  expect(terminal.writes).toEqual(['é😀']);
  expect(acknowledgements).toEqual([]);
  terminal.parse();
  await Promise.resolve();
  await Promise.resolve();
  expect(acknowledgements).toEqual([offset]);
  outputs.closeAll();
});
