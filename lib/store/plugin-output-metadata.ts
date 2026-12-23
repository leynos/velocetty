/** @file Groups all same-session next writes under one ordered source invocation. */
import type {Middleware, Dispatch} from 'redux';
import {isObject, isFunction} from '@shared/types/guards';
import {isOutputByteOffset} from '../utils/output-byte-offset';
import {OutputSourceGroup} from '../utils/output-source-group';
import type {OutputRegistry} from '../utils/output-registry';

type PluginResult = ReturnType<ReturnType<ReturnType<Middleware>>>;
type PluginNext = (action: unknown) => PluginResult;
const sourceGroup = Symbol('output-source-group');
type OutputAction = {type: 'SESSION_PTY_DATA'; uid: string; outputBytes?: unknown};
const isPtyOutput = (value: unknown): value is OutputAction =>
  isObject(value) &&
  'type' in value &&
  value.type === 'SESSION_PTY_DATA' &&
  'uid' in value &&
  typeof value.uid === 'string';
const hasSourceOffset = (value: unknown): value is OutputAction & {outputBytes: number} =>
  isPtyOutput(value) && isOutputByteOffset(value.outputBytes);

/** Reads only the private group attached at the final plugin boundary.
 * Example: getOutputSourceGroup(action) identifies the original invocation.
 */
export const getOutputSourceGroup = (action: unknown): OutputSourceGroup | undefined =>
  isObject(action) && sourceGroup in action && action[sourceGroup] instanceof OutputSourceGroup
    ? action[sourceGroup]
    : undefined;

function nextUngrouped(action: unknown, next: PluginNext): PluginResult {
  if (!isObject(action)) return next(action);
  if (!(sourceGroup in action)) return next(action);
  const {[sourceGroup]: _group, ...write} = action;
  return next(write);
}
function nextWithGroup(action: OutputAction, next: PluginNext, group?: OutputSourceGroup): PluginResult {
  if (!group) return nextUngrouped(action, next);
  let active = true;
  Object.defineProperty(action, sourceGroup, {get: () => (active ? group : undefined), configurable: true});
  try {
    return next(action);
  } finally {
    active = false;
    Reflect.deleteProperty(action, sourceGroup);
  }
}
function forwardOutput(action: OutputAction, next: PluginNext, group?: OutputSourceGroup): PluginResult {
  const {outputBytes: _bytes, ...write} = action;
  return nextWithGroup(write, next, group);
}
const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  isObject(value) && 'then' in value && isFunction(value.then);

function invokePlugin(invoke: () => PluginResult, group?: OutputSourceGroup): PluginResult {
  try {
    const result = invoke();
    if (!group) return result;
    if (isPromiseLike(result)) {
      void Promise.resolve(result).then(
        () => group.settle(),
        () => group.fail()
      );
    } else group.settle();
    return result;
  } catch (error) {
    group?.fail();
    throw error;
  }
}

/** Preserves synchronous dispatch/return values and observes a returned Promise without replacing it.
 * Example: applyMiddleware(withOutputMetadata(plugins.middleware, outputs), writer).
 * All same-UID next writes belong to the invocation; none individually owns source bytes.
 * Async plugins must return a Promise covering all forwarding. A void-return delayed burst
 * works within one turn, but later turns after completion are synthetic. Swallowed or failed
 * invocations cannot safely acknowledge source data and remain pending until session closure.
 */
export function withOutputMetadata<Extension, State, D extends Dispatch>(
  plugins: Middleware<Extension, State, D>,
  outputs: OutputRegistry
): Middleware<Extension, State, D> {
  return (store) => {
    const bindNext = plugins(store);
    return (next) => (action) => {
      if (!hasSourceOffset(action)) return bindNext((write) => nextUngrouped(write, next))(action);
      const uid = action.uid;
      const bytes = action.outputBytes;
      const group = outputs.lookup(uid)?.beginSourceOutput(bytes);
      const forward: PluginNext = (write) => {
        if (!isPtyOutput(write)) return nextUngrouped(write, next);
        return forwardOutput(write, next, write.uid === uid ? group : undefined);
      };
      return invokePlugin(() => bindNext(forward)(action), group);
    };
  };
}
