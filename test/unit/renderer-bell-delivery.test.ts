/** @file Exercise pending bell loads across renderer config deliveries. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

import type {configOptions} from '@shared/types/config';

import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

type PendingAudio = ReturnType<typeof Promise.withResolvers<string | null>>;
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

async function settleAudio(
  event: string,
  requests: PendingAudio[],
  active: PendingAudio | undefined,
  dispatches: Dispatch[]
) {
  const before = dispatches.length;
  const request = requests.shift();
  if (event === 'resolve') request?.resolve('AAA');
  else request?.reject(new Error('read failed'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const publishes = request !== undefined && request === active;
  expect(dispatches).toHaveLength(before + Number(publishes));
  if (publishes) expect(dispatches.at(-1)?.config.bellSound).toBe(event === 'resolve' ? 'base64,AAA' : null);
}

test('only the latest live delivery may publish asynchronous audio', async () => {
  const steps = fc.array(fc.constantFrom('sound', 'silence', 'resolve', 'reject', 'dispose'), {maxLength: 24});
  await fc.assert(
    fc.asyncProperty(steps, async (events) => {
      const configs = [soundConfig()];
      const requests: PendingAudio[] = [];
      const renderer = startRenderer(configs, () => {
        const request = Promise.withResolvers<string | null>();
        requests.push(request);
        return request.promise;
      });
      let current: PendingAudio | undefined = requests[0];
      let disposed = false;
      for (const [index, event] of events.entries()) {
        const before = renderer.dispatches.length;
        if (event === 'dispose') {
          disposed = true;
          renderer.dispose();
        } else if (['sound', 'silence'].includes(event)) {
          const enabled = event === 'sound';
          configs.push(
            soundConfig({css: String(index), bell: enabled ? 'SOUND' : false, bellSoundURL: index + '.wav'})
          );
          renderer.deliver();
          current = enabled ? requests.at(-1) : undefined;
          expect(renderer.dispatches).toHaveLength(before + Number(!disposed && !enabled));
        } else {
          await settleAudio(event, requests, disposed ? undefined : current, renderer.dispatches);
        }
      }
      renderer.dispose();
    }),
    {seed: 441_294, numRuns: fastCheckRunCount()}
  );
});
