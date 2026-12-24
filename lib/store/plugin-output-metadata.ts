/** @file Groups all same-session next writes under one ordered source invocation. */
import type {Middleware, Dispatch} from 'redux';
import {isObject, isFunction} from '@shared/types/guards';
import {isOutputByteOffset} from '../utils/output-byte-offset';
import type {OutputSourceGroup} from '../utils/output-source-group';
import type {OutputWiring} from './write-middleware';
import {pluginOutputEnvelope} from './plugin-output-envelope';

type PluginResult = ReturnType<ReturnType<ReturnType<Middleware>>>;
type PluginNext = (action: unknown) => PluginResult;
type OutputAction = {type: 'SESSION_PTY_DATA'; uid: string; outputBytes?: unknown};
const isPtyOutput = (value: unknown): value is OutputAction =>
  isObject(value) &&
  'type' in value &&
  value.type === 'SESSION_PTY_DATA' &&
  'uid' in value &&
  typeof value.uid === 'string';
const hasSourceOffset = (value: unknown): value is OutputAction & {outputBytes: number} =>
  isPtyOutput(value) && isOutputByteOffset(value.outputBytes);

function forwardOutput(action: OutputAction, next: PluginNext, group?: OutputSourceGroup): PluginResult {
  const {outputBytes: _bytes, ...write} = action;
  return next(group ? pluginOutputEnvelope(write, group) : write);
}
const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  isObject(value) && 'then' in value && isFunction(value.then);

function invokePlugin(
  invoke: () => PluginResult,
  group: OutputSourceGroup | undefined,
  fail: () => void
): PluginResult {
  try {
    const result = invoke();
    if (!group) return result;
    if (isPromiseLike(result)) {
      void Promise.resolve(result).then(() => group.settle(), fail);
    } else group.settle();
    return result;
  } catch (error) {
    fail();
    throw error;
  }
}

/** Preserves synchronous dispatch/return values and observes a returned Promise without replacing it.
 * Example: applyMiddleware(trackPluginOutputGroups(plugins.middleware, wiring), writer).
 * All same-UID next writes belong to the invocation; none individually owns source bytes.
 * Async plugins must return a Promise covering all forwarding. A void-return delayed burst
 * works within one turn, but later turns after completion are synthetic. A throw or rejection
 * ends forwarding. Release its credit in order after all submitted fragments parse.
 * A silent return without writes can still represent deferred forwarding.
 */
export function trackPluginOutputGroups<Extension, State, D extends Dispatch>(
  plugins: Middleware<Extension, State, D>,
  {outputs, acknowledge, diagnostics}: OutputWiring
): Middleware<Extension, State, D> {
  return (store) => {
    const bindNext = plugins(store);
    return (next) => (action) => {
      if (!hasSourceOffset(action)) {
        return bindNext(next)(action);
      }
      const uid = action.uid;
      const bytes = action.outputBytes;
      const group = outputs.lookup(uid)?.beginSourceOutput(bytes);
      const forward: PluginNext = (write) => {
        if (!isPtyOutput(write)) return next(write);
        return forwardOutput(write, next, write.uid === uid ? group : undefined);
      };
      const fail = () => {
        group?.fail((offset) => acknowledge(uid, offset));
        diagnostics.reportPluginFailure();
      };
      return invokePlugin(() => bindNext(forward)(action), group, fail);
    };
  };
}
