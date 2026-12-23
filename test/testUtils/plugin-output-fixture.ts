/** @file Controls parser and render completion for the plugin output tests. */
import {applyMiddleware, legacy_createStore as createStore, type Middleware} from 'redux';
import {trackPluginOutputGroups} from '../../lib/store/plugin-output-metadata';
import {createWriteMiddleware} from '../../lib/store/write-middleware';
import {SessionOutputFlow} from '../../app/session-output-flow';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {utf8ByteLength} from '../../lib/utils/output-byte-offset';

import {isObject} from '@shared/types/guards';

const noop = () => {};
export const isOutput = (action: unknown): action is {type: string; uid: string; data: string; now: number} =>
  isObject(action) &&
  'type' in action &&
  action.type === 'SESSION_PTY_DATA' &&
  'uid' in action &&
  typeof action.uid === 'string' &&
  'data' in action &&
  typeof action.data === 'string' &&
  'now' in action &&
  typeof action.now === 'number';

export const passthrough: Middleware = () => (next) => (action) => next(action);
type FixtureOptions = {freezeWrites?: boolean; attach?: boolean};
/** Drives output through real Redux middleware and controls each xterm callback.
 * Example: fixture(plugin, {attach: false}) starts with no terminal mount.
 */
export function fixture(plugin: Middleware = passthrough, options: FixtureOptions = {}) {
  const tasks: Array<() => void> = [];
  const output = new TerminalOutput(() => noop, {scheduleAcknowledgement: (task) => tasks.push(task)});
  let handle = output;
  const outputs = new OutputRegistry(() => handle);
  outputs.ensureSession('session');
  const writes: Array<{data: string; parsed(): void}> = [];
  let paint = noop;
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, parsed) {
      writes.push({data, parsed});
    },
    refresh: noop,
    onRender(listener) {
      paint = listener;
      return {
        dispose() {
          paint = noop;
        }
      };
    }
  };
  // SAFETY: The output surface adapter only accesses opacity on this DOM fixture.
  const element = {style: {opacity: ''}} as HTMLElement;
  if (options.attach !== false) output.attach(terminal, element);
  const pauses: boolean[] = [];
  const flow = new SessionOutputFlow((paused) => pauses.push(paused));
  const acknowledgements: number[] = [];
  const writer = createWriteMiddleware({
    outputs,
    acknowledge: (_uid, bytes) => {
      acknowledgements.push(bytes);
      flow.acknowledge(bytes);
    },
    diagnostics: {rejectOutputOffset: noop}
  });
  const sourceOffsets: Array<number | undefined> = [];
  const observe: Middleware = () => (next) => (action) => {
    if (isOutput(action)) sourceOffsets.push(outputs.sourceGroupFor(action)?.bytes);
    return next(action);
  };
  const store = createStore(
    (state = 0, action) => {
      if (options.freezeWrites && isOutput(action)) Object.freeze(action);
      return state;
    },
    applyMiddleware(trackPluginOutputGroups(plugin, outputs), observe, writer)
  );
  const source = (data: string) => {
    const offset = output.recordReceivedBytes(data);
    flow.recordProduced(utf8ByteLength(data));
    const action = {type: 'SESSION_PTY_DATA', uid: 'session', data, now: 1, outputBytes: offset};
    return {action, offset};
  };
  const flush = () => {
    while (tasks.length > 0) tasks.shift()?.();
  };
  const hideAndRestore = (target: number) => {
    output.updateVisibility(false, noop);
    output.updateVisibility(true, (token) => output.barrier(token, target));
  };
  return {
    output,
    outputs,
    writes,
    sourceOffsets,
    element,
    pauses,
    acknowledgements,
    flow,
    store,
    source,
    flush,
    tasks,
    paint: () => paint(),
    hideAndRestore,
    attach: () => output.attach(terminal, element),
    replace(replacement: TerminalOutput) {
      handle = replacement;
      outputs.ensureSession('session');
    },
    close() {
      outputs.closeAll();
      flow.close();
    }
  };
}
