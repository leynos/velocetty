/** @file Preserves source-output offsets through per-action plugin middleware. */
import type {Middleware, Dispatch, MiddlewareAPI} from 'redux';
import {isObject} from '@shared/types/guards';
import {isOutputByteOffset} from '../utils/terminal-output';

// Redux plugins own their return values. This bridge passes them through unchanged.
type PluginResult = ReturnType<ReturnType<ReturnType<Middleware>>>;
type PluginNext = (action: unknown) => PluginResult;

type SourceOutput = {type: 'SESSION_PTY_DATA'; uid: string; outputBytes: number};

const isPtyOutput = (value: unknown): value is {type: 'SESSION_PTY_DATA'; uid: string} => {
  if (!isObject(value)) return false;
  if (!('type' in value) || value.type !== 'SESSION_PTY_DATA') return false;
  return 'uid' in value && typeof value.uid === 'string';
};
const hasSourceOffset = (value: unknown): value is SourceOutput => {
  if (!isPtyOutput(value)) return false;
  return 'outputBytes' in value && isOutputByteOffset(value.outputBytes);
};

const forwardSynthetic = (action: unknown, next: PluginNext): PluginResult => {
  if (!isPtyOutput(action)) return next(action);
  if (!('outputBytes' in action)) return next(action);
  const {outputBytes: _sourceBytes, ...synthetic} = action;
  return next(synthetic);
};

/** Retains source metadata when a plugin rebuilds a source action.
 * Example: preserveOutputMetadata(source, next)({...source, data: 'decorated'}).
 * Each source action owns its closure, including delayed forwarding and nested dispatch.
 */
export function preserveOutputMetadata(source: unknown, next: PluginNext) {
  const metadata = hasSourceOffset(source) ? {uid: source.uid, bytes: source.outputBytes} : undefined;
  let forwarded = false;
  return (action: unknown) => {
    if (!metadata) return next(action);
    if (forwarded) return forwardSynthetic(action, next);
    if (!isPtyOutput(action) || action.uid !== metadata.uid) return forwardSynthetic(action, next);
    forwarded = true;
    if ('outputBytes' in action && action.outputBytes === metadata.bytes) return next(action);
    return next({...action, outputBytes: metadata.bytes});
  };
}

/** Runs the installed plugin chain with source metadata attached at its exit.
 * Example: runPluginMiddleware(store, next, action, installedMiddlewares).
 */
export function runPluginMiddleware(
  store: MiddlewareAPI<Dispatch>,
  next: PluginNext,
  action: unknown,
  middlewares: Middleware[]
): PluginResult {
  const forward = preserveOutputMetadata(action, next);
  const remainingMiddleware =
    (remaining: Middleware[]) =>
    (value: unknown): PluginResult =>
      remaining.length > 0 ? remaining[0](store)(remainingMiddleware(remaining.slice(1)))(value) : forward(value);
  return remainingMiddleware(middlewares)(action);
}
