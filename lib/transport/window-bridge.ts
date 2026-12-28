/** @file Sole renderer access to the isolated preload. */
import {z} from 'zod';
import type {RendererBridge} from '@shared/ipc/bridge';
import type {IpcCommands, MainEvents} from '@shared/types/common';
import {ipcResponseSchemas} from './ipc-schemas';

declare global {
  var velocetty: RendererBridge | undefined;
}

const entry = z.object({name: z.string(), version: z.string().nullable(), url: z.url({protocol: /^file$/})});
const snapshot = z.object({
  name: z.string(),
  release: z.string(),
  config: ipcResponseSchemas.getDecoratedConfig,
  entries: z.array(entry),
  deprecated: ipcResponseSchemas.getDeprecatedConfig
});

// Electron loads this module in each renderer document, so validated bootstrap
// state remains local to that document's module graph.
let current: z.infer<typeof snapshot> | undefined;
const invalidate = () => {
  current = undefined;
};
let unsubscribeChanges: (() => void)[] | undefined;

/** Example: initialize once before reading window state or loading decorators. */
export function initializeWindowBridge() {
  if (unsubscribeChanges) return;
  const api = bridge();
  unsubscribeChanges = [api.onConfig(invalidate), api.onPlugins(invalidate)];
}

/** Read a validated profile after reload. Throws on missing or invalid bootstrap data. */
export function readWindow() {
  current ??= snapshot.parse(bridge().readBootstrap());
  return current;
}

/** Example: obtain the named preload functions from a mounted renderer. */
export function bridge() {
  const api = globalThis.velocetty;
  if (!api) throw new Error('Missing isolated preload');
  return api;
}
export const platform = () => globalThis.velocetty?.platform ?? 'linux';
export const hasBridge = () => Boolean(globalThis.velocetty);

type Callback = (...args: never[]) => void;
const removals = new Map<Callback, Map<string, () => void>>();
function listen(channel: string, callback: Callback) {
  // SAFETY: Adapt legacy listeners to receive only the named data arguments.
  const call = callback as (...values: unknown[]) => void;
  const api = bridge();
  if (channel === 'init') return api.onReady((uid, name) => call(undefined, uid, name));
  if (channel === 'config change') return api.onConfig(() => call());
  if (channel === 'plugins change') return api.onPlugins(() => call());
  return api.onMessage((message) => call(undefined, message));
}
const message = z.object({ev: z.string(), data: z.unknown().optional()});

export const windowPort = {
  invoke<K extends keyof IpcCommands>(channel: K, ...args: Parameters<IpcCommands[K]>) {
    // SAFETY: The mapped capability has the same input tuple as its key.
    const invoke = bridge().commands[channel] as (
      ...args: Parameters<IpcCommands[K]>
    ) => Promise<ReturnType<IpcCommands[K]>>;
    return invoke(...args);
  },
  on(channel: string, callback: Callback) {
    const listeners = removals.get(callback) ?? new Map<string, () => void>();
    listeners.get(channel)?.();
    listeners.set(channel, listen(channel, callback));
    removals.set(callback, listeners);
  },
  removeListener(channel: string, callback: Callback) {
    const listeners = removals.get(callback);
    listeners?.get(channel)?.();
    listeners?.delete(channel);
    if (!listeners?.size) removals.delete(callback);
  },
  send(_channel: string, payload: unknown) {
    const {ev, data} = message.parse(payload);
    const events = bridge().events;
    if (!Object.hasOwn(events, ev)) throw new Error('Unknown window event');
    // SAFETY: Only own event methods in the fixed preload object are callable.
    events[ev as keyof MainEvents](data);
  }
};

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
