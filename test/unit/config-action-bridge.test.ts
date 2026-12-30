/** @file Exercise cached configuration reads and Windows build metadata through the preload. */
import {expect, test} from 'bun:test';
import defaults from '../../app/config/config-default.json';
import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {getConfig} from '../../lib/utils/config';

test('window settings are isolated and Windows metadata follows the host on load and reload', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');
  let reads = 0;
  const host = {
    platform: 'win32',
    readBootstrap: () => {
      reads++;
      return {name: 'work', release: '10.0.22631', entries: [], deprecated: {}, config: defaults.config};
    }
  };
  try {
    Object.defineProperty(globalThis, 'velocetty', {configurable: true, value: host});
    const first = getConfig();
    const fontSize = first.fontSize;
    const initialBlue = first.colors.blue;
    first.fontSize = fontSize + 1;
    first.colors.blue = '#123456';
    const second = getConfig();
    expect(second.fontSize).toBe(fontSize);
    expect(second.colors.blue).toBe(initialBlue);
    for (const action of [loadConfig, reloadConfig]) {
      expect(action(first)).toHaveProperty('windowsBuild', 22_631);
    }
    expect(reads).toBe(1);
    host.platform = 'linux';
    for (const action of [loadConfig, reloadConfig]) expect(action(first)).not.toHaveProperty('windowsBuild');
    Reflect.deleteProperty(globalThis, 'velocetty');
    for (const action of [loadConfig, reloadConfig]) expect(action(first)).not.toHaveProperty('windowsBuild');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'velocetty', previous);
    else Reflect.deleteProperty(globalThis, 'velocetty');
  }
});
