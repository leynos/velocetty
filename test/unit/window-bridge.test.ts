/**
 * @file Check explicit window invalidation and event selection with a narrow preload fixture.
 * Real snapshot validation runs on every cache miss.
 */
import {expect, test} from 'bun:test';
import defaults from '../../app/config/config-default.json';
import {importFresh} from '../testUtils/import-fresh';

function missingSubscription(): never {
  throw new Error('Missing preload subscription');
}

test('window invalidation subscribes explicitly and only known events dispatch', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');
  const received: string[] = [];
  const subscriptions = {config: 0, plugins: 0};
  let name = 'initial';
  let config: typeof defaults.config | 'invalid config' = defaults.config;
  let configChanged: () => void = missingSubscription;
  let pluginsChanged: () => void = missingSubscription;
  const preload = {
    readBootstrap: () => ({name, release: '1', entries: [], deprecated: {}, config}),
    onConfig: (fn: () => void) => {
      subscriptions.config += 1;
      configChanged = fn;
      return () => {};
    },
    onPlugins: (fn: () => void) => {
      subscriptions.plugins += 1;
      pluginsChanged = fn;
      return () => {};
    },
    events: {command: (id: string) => received.push(id)}
  };
  Object.defineProperty(globalThis, 'velocetty', {configurable: true, value: preload});
  try {
    const {initializeWindowBridge, readWindowOrThrow, windowPort} = await importFresh<
      typeof import('../../lib/transport/window-bridge')
    >('../../lib/transport/window-bridge', 'window_bridge_explicit_initialization');
    expect(subscriptions).toEqual({config: 0, plugins: 0});
    initializeWindowBridge();
    initializeWindowBridge();
    expect(subscriptions).toEqual({config: 1, plugins: 1});
    const initial = readWindowOrThrow();
    name = 'configured';
    expect(readWindowOrThrow()).toBe(initial);
    configChanged();
    const configured = readWindowOrThrow();
    expect(configured.name).toBe('configured');
    name = 'reloaded';
    expect(readWindowOrThrow()).toBe(configured);
    pluginsChanged();
    expect(readWindowOrThrow().name).toBe('reloaded');
    config = {...defaults.config, webGLRendererMaxContexts: 0};
    configChanged();
    expect(() => readWindowOrThrow()).toThrow();
    config = 'invalid config';
    configChanged();
    expect(() => readWindowOrThrow()).toThrow();
    config = defaults.config;
    configChanged();
    expect(readWindowOrThrow().name).toBe('reloaded');
    for (const ev of ['unknown', 'toString'])
      expect(() => windowPort.send('rpc', {ev, data: 'rejected'})).toThrow('Unknown window event');
    windowPort.send('rpc', {ev: 'command', data: 'accepted'});
    expect(received).toEqual(['accepted']);
  } finally {
    if (original) Object.defineProperty(globalThis, 'velocetty', original);
    else Reflect.deleteProperty(globalThis, 'velocetty');
  }
});

test('an absent preload cannot supply a platform', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');
  const {platform} = await importFresh<typeof import('../../lib/transport/window-bridge')>(
    '../../lib/transport/window-bridge',
    'independent_listener_registries'
  );
  try {
    Reflect.deleteProperty(globalThis, 'velocetty');
    expect(platform).toThrow('Missing isolated preload');
  } finally {
    if (original) Object.defineProperty(globalThis, 'velocetty', original);
    else Reflect.deleteProperty(globalThis, 'velocetty');
  }
});

test('two ports never share listener registrations', async () => {
  const {createWindowPort} = await import('../../lib/transport/window-bridge');
  const removed: number[] = [];
  let next = 0;
  const onConfig = () => {
    const id = next++;
    return () => removed.push(id);
  };
  const source = () => ({
    onConfig,
    onPlugins: missingSubscription,
    onReady: missingSubscription,
    onMessage: missingSubscription,
    get commands(): never {
      return missingSubscription();
    },
    get events(): never {
      return missingSubscription();
    }
  });
  const first = createWindowPort(source, new Map());
  const second = createWindowPort(source, new Map());
  const callback = missingSubscription;
  first.on('config change', callback);
  second.on('config change', callback);
  expect(removed).toEqual([]);
  second.removeListener('config change', callback);
  expect(removed).toEqual([1]);
  first.removeListener('config change', callback);
  expect(removed).toEqual([1, 0]);
});
