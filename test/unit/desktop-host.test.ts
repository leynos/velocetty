/** @file Exercise host-specific window defaults and optional extension startup without an Electron session.
 * The suite exercises dev-extensions and window-options.
 */
import {expect, test} from 'bun:test';
import {installDevExtensions} from '../../app/dev-extensions';
import {createWindowOptions} from '../../app/ui/window-options';

const appearance = {backgroundColor: '#123456'};
const host = {platform: 'linux', icon: 'desktop.png', isDev: false, debug: false};

for (const platform of ['darwin', 'linux', 'win32']) {
  test(`${platform} uses the expected native window frame and starts hidden`, () => {
    const options = createWindowOptions(appearance, {}, {...host, platform});
    const nativeFrame = platform === 'darwin';
    expect(options).toMatchObject({frame: nativeFrame, transparent: nativeFrame, show: false, icon: host.icon});
  });
}

test('debug and development show the window unless the caller overrides visibility', () => {
  for (const overrides of [{isDev: true}, {debug: true}]) {
    const runtime = {...host, ...overrides};
    expect(createWindowOptions(appearance, {}, runtime).show).toBe(true);
    expect(createWindowOptions(appearance, {show: false}, runtime).show).toBe(false);
  }
});

function unexpectedAccess(): never {
  throw new Error('Unexpected development tool access');
}

test('production starts without touching extension downloads or the default session', async () => {
  const result = await installDevExtensions({
    isDev: false,
    forceDownload: true,
    registry: unexpectedAccess,
    source: unexpectedAccess,
    warn: unexpectedAccess
  });
  expect(result).toEqual([]);
});

test('a failed download warns once while another extension replaces its installed copy', async () => {
  const failure = new Error('download failed');
  const warnings: unknown[] = [];
  const events: string[] = [];
  const results = await installDevExtensions({
    isDev: true,
    forceDownload: true,
    source: async () => ({
      ids: ['first', 'second'],
      download: async (id, force) => {
        events.push(`download ${id} ${force}`);
        if (id === 'first') throw failure;
        return 'downloaded';
      }
    }),
    registry: () => ({
      getExtension: (id) => (id === 'second' ? {id} : null),
      removeExtension: (id) => events.push(`remove ${id}`),
      loadExtension: async (folder, options) => {
        events.push(`load ${folder} ${options.allowFileAccess}`);
        return {name: 'Second'};
      }
    }),
    warn: (reason) => warnings.push(reason)
  });
  expect(events).toEqual(['download first true', 'download second true', 'remove second', 'load downloaded true']);
  expect(warnings).toEqual([failure]);
  expect(results).toEqual([
    {status: 'rejected', reason: failure},
    {status: 'fulfilled', value: 'Second'}
  ]);
});
