/** @file Exercise pending bell loads across renderer config deliveries. */
import {expect, test} from 'bun:test';

import type {configOptions} from '@shared/types/config';

import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

type Dispatch = Readonly<{kind: 'load' | 'reload'; config: configOptions}>;

function soundConfig(overrides: Partial<configOptions> = {}): configOptions {
  return {...makeParsedConfig({}).config, bell: 'SOUND', bellSound: null, bellSoundURL: 'bell.wav', ...overrides};
}

function startRenderer(
  configurations: readonly configOptions[],
  getBase64FileData: (path: string) => Promise<string | null>
) {
  let nextConfig = 0;
  let ui: Pick<configOptions, 'bellSound' | 'bellSoundURL'> = {bellSound: null, bellSoundURL: null};
  const listeners = new Set<() => void>();
  const dispatches: Dispatch[] = [];
  const dispose = initializeRendererConfig({
    actions: {
      loadConfig(config) {
        dispatches.push({kind: 'load', config});
        return loadConfig(config);
      },
      reloadConfig(config) {
        dispatches.push({kind: 'reload', config});
        return reloadConfig(config);
      }
    },
    config: {
      getConfig: () => {
        throw new Error('Cached config reads are not part of renderer delivery');
      },
      deliverRendererConfig() {
        const config = configurations[nextConfig];
        if (!config) throw new Error(`No renderer config for delivery ${nextConfig}`);
        nextConfig++;
        return config;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    },
    getBase64FileData,
    store: {
      dispatch(action) {
        if ('config' in action)
          ui = {bellSound: action.config.bellSound ?? null, bellSoundURL: action.config.bellSoundURL ?? null};
      },
      getState: () => ({ui, settingsTab: {isActive: false}})
    }
  });
  return {dispatches, deliver: () => [...listeners].forEach((listener) => listener()), dispose};
}

test('switching to silence cancels a pending bell load', async () => {
  const pending = Promise.withResolvers<string | null>();
  const initial = soundConfig();
  const silence = soundConfig({bell: false, bellSoundURL: null});
  const renderer = startRenderer([initial, silence], () => pending.promise);

  renderer.deliver();
  expect(renderer.dispatches.map(({kind}) => kind)).toEqual(['load', 'reload']);
  expect(renderer.dispatches[1]?.config.bellSound).toBeNull();

  pending.resolve('STALE');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(renderer.dispatches).toHaveLength(2);
  renderer.dispose();
});

test('a newer same-url delivery keeps the loaded bell and rejects its stale read', async () => {
  const pending = Promise.withResolvers<string | null>();
  let requests = 0;
  const loaded = soundConfig({bellSound: 'base64,READY'});
  const next = soundConfig({bellSound: null, css: '.updated{}'});
  const renderer = startRenderer([loaded, next], () => {
    requests++;
    return pending.promise;
  });

  renderer.deliver();
  expect(requests).toBe(1);
  expect(renderer.dispatches[1]?.config.bellSound).toBe('base64,READY');

  pending.resolve('STALE');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(renderer.dispatches).toHaveLength(2);
  renderer.dispose();
});

test('disposing the renderer cancels a pending bell load', async () => {
  const pending = Promise.withResolvers<string | null>();
  const renderer = startRenderer([soundConfig()], () => pending.promise);

  renderer.dispose();
  pending.resolve('STALE');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(renderer.dispatches.map(({kind}) => kind)).toEqual(['load']);
});
