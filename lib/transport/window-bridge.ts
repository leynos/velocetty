/** @file Sole renderer access to the isolated preload. */
import {z} from 'zod';
import type {RendererBridge} from '@shared/ipc/bridge';
import type {IpcCommands, MainEvents} from '@shared/types/common';
import {windowSnapshot as snapshot} from '@shared/ipc/responses';

declare global {
  var velocetty: RendererBridge | undefined;
}

// Each renderer owns one bootstrap cache. Tests can create independent readers.
export function createWindowReader(source: () => RendererBridge) {
  let current: z.infer<typeof snapshot> | undefined;
  let subscribed = false;
  const invalidate = () => {
    current = undefined;
  };
  function initializeWindowBridge() {
    if (subscribed) return;
    const api = source();
    api.onConfig(invalidate);
    api.onPlugins(invalidate);
    subscribed = true;
  }
  function readWindowOrThrow() {
    current ??= snapshot.parse(source().readBootstrap());
    return current;
  }
  return {initializeWindowBridge, readWindowOrThrow};
}

export const {initializeWindowBridge, readWindowOrThrow} = createWindowReader(bridge);

/** Example: a split without an active session uses the window profile. */
export const readWindowProfileSync = () => (hasBridge() ? readWindowOrThrow().name : undefined);

/** Example: obtain the named preload functions from a mounted renderer. */
export function bridge() {
  const api = globalThis.velocetty;
  if (!api) throw new Error('Missing isolated preload');
  return api;
}
export const platform = () => bridge().platform;
export const hasBridge = () => Boolean(globalThis.velocetty);

type Callback = (...args: never[]) => void;
type ListenerRegistry = Map<Callback, Map<string, () => void>>;
type WindowCapabilities = Pick<
  RendererBridge,
  'onConfig' | 'onPlugins' | 'onReady' | 'onMessage' | 'commands' | 'events'
>;
function listen(api: WindowCapabilities, channel: string, callback: Callback) {
  // SAFETY: Adapt legacy listeners to receive only the named data arguments.
  const call = callback as (...values: unknown[]) => void;
  if (channel === 'init') return api.onReady((uid, name) => call(undefined, uid, name));
  if (channel === 'config change') return api.onConfig(() => call());
  if (channel === 'plugins change') return api.onPlugins(() => call());
  return api.onMessage((message) => call(undefined, message));
}
const message = z.object({ev: z.string(), data: z.unknown().optional()});

/** Example: createWindowPort(bridge, new Map()) isolates a renderer's subscriptions. */
export function createWindowPort(source: () => WindowCapabilities, removals: ListenerRegistry) {
  return {
    invoke<K extends keyof IpcCommands>(channel: K, ...args: Parameters<IpcCommands[K]>) {
      // SAFETY: The mapped capability has the same input tuple as its key.
      const invoke = source().commands[channel] as (
        ...args: Parameters<IpcCommands[K]>
      ) => Promise<ReturnType<IpcCommands[K]>>;
      return invoke(...args);
    },
    on(channel: string, callback: Callback) {
      const listeners = removals.get(callback) ?? new Map<string, () => void>();
      listeners.get(channel)?.();
      listeners.set(channel, listen(source(), channel, callback));
      removals.set(callback, listeners);
    },
    removeListener(channel: string, callback: Callback) {
      const listeners = removals.get(callback);
      if (!listeners) return;
      listeners.get(channel)?.();
      listeners.delete(channel);
      if (listeners.size === 0) removals.delete(callback);
    },
    send(_channel: string, payload: unknown) {
      const {ev, data} = message.parse(payload);
      const events = source().events;
      if (!Object.hasOwn(events, ev)) throw new Error('Unknown window event');
      // SAFETY: The fixed preload methods validate legacy envelopes before sending.
      const emit = events[ev as keyof MainEvents] as (payload: unknown) => void;
      emit(data);
    }
  };
}
export const windowPort = createWindowPort(bridge, new Map());

/** Example: apply the configured zoom to the application windows after a settings refresh. */
export const zoomWindows = () => bridge().zoomWindows();

/** Example: enable renderer output diagnostics only when the preload opts in. */
export const debugOutputEnabled = () => bridge().debugOutput;

/** Example: invoke the returned function to detach both subscriptions. */
export function subscribeWindowChanges(fn: () => void) {
  const api = bridge();
  const config = api.onConfig(fn);
  const plugins = api.onPlugins(fn);
  return () => {
    config();
    plugins();
  };
}
