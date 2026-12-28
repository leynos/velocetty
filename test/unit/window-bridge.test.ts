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
    const {initializeWindowBridge, readWindow, windowPort} = await importFresh<
      typeof import('../../lib/transport/window-bridge')
    >('../../lib/transport/window-bridge', 'window_bridge_explicit_initialization');
    expect(subscriptions).toEqual({config: 0, plugins: 0});
    initializeWindowBridge();
    initializeWindowBridge();
    expect(subscriptions).toEqual({config: 1, plugins: 1});
    const initial = readWindow();
    name = 'configured';
    expect(readWindow()).toBe(initial);
    configChanged();
    const configured = readWindow();
    expect(configured.name).toBe('configured');
    name = 'reloaded';
    expect(readWindow()).toBe(configured);
    pluginsChanged();
    expect(readWindow().name).toBe('reloaded');
    config = 'invalid config';
    configChanged();
    expect(() => readWindow()).toThrow();
    config = defaults.config;
    configChanged();
    expect(readWindow().name).toBe('reloaded');
    for (const ev of ['unknown', 'toString'])
      expect(() => windowPort.send('rpc', {ev, data: 'rejected'})).toThrow('Unknown window event');
    windowPort.send('rpc', {ev: 'command', data: 'accepted'});
    expect(received).toEqual(['accepted']);
  } finally {
    if (original) Object.defineProperty(globalThis, 'velocetty', original);
    else Reflect.deleteProperty(globalThis, 'velocetty');
  }
});
