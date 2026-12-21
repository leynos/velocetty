/** @file Injected parser acknowledgements at the Redux write boundary. */
import {expect, test} from 'bun:test';
import {createWriteMiddleware} from '../../lib/store/write-middleware';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {legacy_createStore as createStore, applyMiddleware} from 'redux';

const noop = () => {};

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
  const middleware = createWriteMiddleware(outputs, (uid, bytes) => acknowledgements.push([uid, bytes]));
  const store = createStore((state = 0) => state, applyMiddleware(middleware));
  const bytes = output.recordReceivedBytes('é');
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'decorated', now: 1, outputBytes: bytes});
  expect(writes).toEqual(['decorated']);
  expect(acknowledgements).toEqual([]);
  parsed();
  await Promise.resolve();
  expect(acknowledgements).toEqual([['session', 2]]);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'session', data: 'invalid', now: 1, outputBytes: -1});
  expect(writes).toEqual(['decorated']);
  store.dispatch({type: 'SESSION_PTY_DATA', uid: 'unknown', data: 'synthetic', now: 1});
  expect(outputs.lookup('unknown')).toBeUndefined();
  outputs.closeAll();
});
