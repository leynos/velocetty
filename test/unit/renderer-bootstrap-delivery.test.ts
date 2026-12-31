/** @file Verify the renderer bootstrap delivery contract and pending bell loads. */
import {expect, expectTypeOf, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

import type {configOptions} from '@shared/types/config';

import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

type Input = Parameters<typeof initializeRendererConfig>[0];
type Plugins = Electron.App['plugins'];

test('delivery requires a profile, actions and a dispatch-capable store', () => {
  expectTypeOf<Plugins['deliverRendererConfig']>().toEqualTypeOf<(profile: string) => configOptions>();
  expectTypeOf<Input>().toHaveProperty('actions');
});

// The compiler checks these calls without starting Electron.
export function invalidDelivery(
  plugins: Plugins,
  raw: Omit<Plugins, 'deliverRendererConfig'>,
  start: typeof initializeRendererConfig,
  input: Input
) {
  // @ts-expect-error A numeric profile must never reach configuration lookup.
  plugins.deliverRendererConfig(2);
  // @ts-expect-error The raw plug-in module lacks the application-owned command.
  const incomplete: Plugins = raw;
  // @ts-expect-error A read-only store cannot receive the configuration.
  start({...input, store: {getState: input.store.getState}});
  const {config, store, getBase64FileData} = input;
  // @ts-expect-error Without actions the renderer cannot load or reload.
  start({config, store, getBase64FileData});
  return incomplete;
}

type PendingAudio = ReturnType<typeof Promise.withResolvers<string | null>> & {url: string};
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
  const silence = soundConfig({bell: false, bellSoundURL: null});
  const renderer = startRenderer([soundConfig(), silence], () => pending.promise);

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
  const requests: string[] = [];
  const loaded = soundConfig({bellSound: 'base64,READY'});
  const next = soundConfig({bellSound: null, css: '.updated{}'});
  const renderer = startRenderer([loaded, next], (url) => {
    requests.push(url);
    return pending.promise;
  });

  renderer.deliver();
  expect(requests).toEqual(['bell.wav']);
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

async function settleAudio(
  event: string,
  request: PendingAudio | undefined,
  active: PendingAudio | undefined,
  dispatches: Dispatch[]
) {
  const before = dispatches.length;
  if (event === 'resolve') request?.resolve(request.url);
  else request?.reject(new Error('read failed'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const publishes = request !== undefined && request === active;
  expect(dispatches).toHaveLength(before + Number(publishes));
  if (publishes) expect(dispatches.at(-1)?.config.bellSound).toBe(event === 'resolve' ? `base64,${request.url}` : null);
}

function bellTrial() {
  const configs = [soundConfig()];
  const requests: PendingAudio[] = [];
  const renderer = startRenderer(configs, (url) => {
    const request = {...Promise.withResolvers<string | null>(), url};
    requests.push(request);
    return request.promise;
  });
  let current: PendingAudio | undefined = requests.at(0);
  expect(current?.url).toBe('bell.wav');
  function deliver(index: number, enabled: boolean, disposed: boolean) {
    const before = renderer.dispatches.length;
    const bellSoundURL = index + '.wav';
    configs.push(soundConfig({css: String(index), bell: enabled ? 'SOUND' : false, bellSoundURL}));
    renderer.deliver();
    current = enabled ? requests.at(-1) : undefined;
    if (enabled && !disposed) expect(current?.url).toBe(bellSoundURL);
    expect(renderer.dispatches).toHaveLength(before + Number(!disposed && !enabled));
  }
  return {renderer, requests, deliver, active: () => current};
}

test('an older read completing last cannot overwrite the published bell', async () => {
  const {renderer, requests, deliver, active} = bellTrial();
  deliver(1, true, false);
  await settleAudio('resolve', requests.pop(), active(), renderer.dispatches);
  await settleAudio('resolve', requests.pop(), active(), renderer.dispatches);
  expect(renderer.dispatches.at(-1)?.config.bellSound).toBe('base64,1.wav');
  renderer.dispose();
});

test('only the latest live delivery may publish asynchronous audio', async () => {
  const eventKind = fc.constantFrom('sound', 'silence', 'resolve', 'reject', 'dispose');
  const steps = fc.array(fc.tuple(eventKind, fc.nat(24)), {maxLength: 24});
  await fc.assert(
    fc.asyncProperty(steps, async (events) => {
      const {renderer, requests, deliver, active} = bellTrial();
      let disposed = false;
      for (const [index, [event, choice]] of events.entries()) {
        if (event === 'dispose') {
          disposed = true;
          renderer.dispose();
        } else if (['sound', 'silence'].includes(event)) {
          deliver(index, event === 'sound', disposed);
        } else {
          const [request] = requests.splice(choice % Math.max(1, requests.length), 1);
          await settleAudio(event, request, disposed ? undefined : active(), renderer.dispatches);
        }
      }
      renderer.dispose();
    }),
    {seed: 441_294, numRuns: fastCheckRunCount()}
  );
});
