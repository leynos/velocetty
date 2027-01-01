/** @file Controls parser and render completion for the plugin output tests. */
import {applyMiddleware, legacy_createStore as createStore, type Middleware} from 'redux';
import {readPluginOutputEnvelope} from '../../lib/store/plugin-output-envelope';
import {trackPluginOutputGroups} from '../../lib/store/plugin-output-metadata';
import {createWriteMiddleware, type OutputWiring} from '../../lib/store/write-middleware';
import {SessionOutputFlow} from '../../app/session-output-flow';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {utf8ByteLength} from '@shared/utf8-byte-length';
import {isObject} from '@shared/types/guards';
import {acceptedOffsetTotal} from './accepted-offset-total';

const noop = () => {};
type FixtureOutputAction = {type: string; uid: string; data: string; now: number};
const hasOutputIdentity = (action: unknown): action is {type: 'SESSION_PTY_DATA'; uid: string} =>
  isObject(action) &&
  'type' in action &&
  action.type === 'SESSION_PTY_DATA' &&
  'uid' in action &&
  typeof action.uid === 'string';
export const isOutput = (action: unknown): action is FixtureOutputAction =>
  hasOutputIdentity(action) &&
  'data' in action &&
  typeof action.data === 'string' &&
  'now' in action &&
  typeof action.now === 'number';
export const passthrough: Middleware = () => (next) => (action) => next(action);
type FixtureOptions = {freezeWrites?: boolean; attach?: boolean};

function createSurface(output: TerminalOutput, attached: boolean) {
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
  const attach = () => output.attach(terminal, element);
  if (attached) attach();
  return {writes, element, paint: () => paint(), attach};
}
function createRegistry(output: TerminalOutput) {
  let handle = output;
  const outputs = new OutputRegistry(() => handle);
  outputs.ensureSession('session');
  return {
    outputs,
    replace(replacement: TerminalOutput) {
      handle = replacement;
      outputs.ensureSession('session');
    }
  };
}
function createFlowTracker() {
  const pauses: boolean[] = [];
  const flow = new SessionOutputFlow((paused) => pauses.push(paused));
  const acknowledgements: number[] = [];
  const failures: string[] = [];
  return {flow, pauses, acknowledgements, failures};
}
function createPluginStore(
  plugin: Middleware,
  outputs: OutputRegistry,
  tracker: ReturnType<typeof createFlowTracker>,
  freeze: boolean
) {
  const wiring: OutputWiring = {
    outputs,
    acknowledge: (_uid, bytes) => {
      tracker.acknowledgements.push(bytes);
      tracker.flow.acknowledge(bytes);
    },
    diagnostics: {
      reportPluginFailure: () => tracker.failures.push('failed'),
      rejectOutputOffset: noop,
      reportOffsetExhaustion: noop
    }
  };
  const writer = createWriteMiddleware(wiring);
  const sourceOffsets: Array<number | undefined> = [];
  const observe: Middleware = () => (next) => (action) => {
    const envelope = readPluginOutputEnvelope(action);
    if (isOutput(envelope ? envelope.action : action)) sourceOffsets.push(envelope?.source.bytes);
    return next(action);
  };
  const store = createStore(
    (state = 0, action) => {
      if (freeze && isOutput(action)) Object.freeze(action);
      return state;
    },
    applyMiddleware(trackPluginOutputGroups(plugin, wiring), observe, writer)
  );
  return {store, sourceOffsets};
}
function sourceRequest(output: TerminalOutput, flow: SessionOutputFlow, data: string) {
  const offset = acceptedOffsetTotal(output.recordReceivedBytes(data));
  const production = flow.recordProduced(utf8ByteLength(data));
  if (production.kind !== 'accepted') throw new Error('Expected source production to be accepted');
  const action = {type: 'SESSION_PTY_DATA', uid: 'session', data, now: 1, outputBytes: offset};
  return {action, offset};
}
/** Drives output through real Redux middleware and controls each xterm callback.
 * Example: fixture(plugin, {attach: false}) starts with no terminal mount.
 */
export function fixture(plugin: Middleware = passthrough, options: FixtureOptions = {}) {
  const tasks: Array<() => void> = [];
  const output = new TerminalOutput(() => noop, {scheduleAcknowledgement: (task) => tasks.push(task)});
  const registry = createRegistry(output);
  const tracker = createFlowTracker();
  return {
    output,
    outputs: registry.outputs,
    ...createSurface(output, options.attach !== false),
    ...tracker,
    ...createPluginStore(plugin, registry.outputs, tracker, options.freezeWrites === true),
    source: (data: string) => sourceRequest(output, tracker.flow, data),
    flush() {
      while (tasks.length > 0) tasks.shift()?.();
    },
    tasks,
    hideAndRestore(target: number) {
      output.updateVisibility(false, noop);
      output.updateVisibility(true, (token) => output.barrier(token, target));
    },
    replace: registry.replace,
    close() {
      registry.outputs.closeAll();
      tracker.flow.close();
    }
  };
}
