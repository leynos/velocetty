/** @file Preserve the legacy window profile accessor through the restricted bridge. */
import {expect, test} from 'bun:test';
import defaults from '../../app/config/config-default.json';
import {importFresh} from '../testUtils/import-fresh';

const noChange = () => {};

test('profileName follows the validated window snapshot after configuration changes', async () => {
  const originalBridge = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');
  const originalProfile = Object.getOwnPropertyDescriptor(globalThis, 'profileName');
  let name = 'initial';
  let changed = noChange;
  Object.defineProperty(globalThis, 'velocetty', {
    configurable: true,
    value: {
      readBootstrap: () => ({name, release: '1', entries: [], deprecated: {}, config: defaults.config}),
      onConfig: (listener: () => void) => {
        changed = listener;
        return () => {};
      },
      onPlugins: () => () => {}
    }
  });
  try {
    const {initializeWindowBridge} = await import('../../lib/transport/window-bridge');
    initializeWindowBridge();
    await importFresh('../../lib/utils/config', 'profile_global');
    expect(globalThis.profileName).toBe('initial');
    name = 'other';
    changed();
    expect(globalThis.profileName).toBe('other');
  } finally {
    if (originalProfile) Object.defineProperty(globalThis, 'profileName', originalProfile);
    else Reflect.deleteProperty(globalThis, 'profileName');
    if (originalBridge) Object.defineProperty(globalThis, 'velocetty', originalBridge);
    else Reflect.deleteProperty(globalThis, 'velocetty');
  }
});
