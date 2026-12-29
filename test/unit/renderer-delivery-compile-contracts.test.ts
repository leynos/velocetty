/** @file Pin the main-process delivery command and its renderer bootstrap dependencies. */
import {expectTypeOf, test} from 'bun:test';
import type {configOptions} from '@shared/types/config';
import type {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';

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
