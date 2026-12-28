/**
 * @file The decorated-config getters perform no writes.
 *
 * Plugin defaults are persisted once at start-up, so a read of the decorated
 * configuration must not write the config file. `app/plugins.ts` patches
 * `Module._load` while it loads, so its source is the safe inspection surface
 * (the same approach `config-composition.test.ts` uses).
 */
import {expect, test} from 'bun:test';
import {readFile} from 'node:fs/promises';

const pluginsSource = async (): Promise<string> => readFile(new URL('../../app/plugins.ts', import.meta.url), 'utf8');

/** Returns one exported arrow function's body. */
const bodyOf = (source: string, name: string): string => {
  const start = source.indexOf(`export const ${name} =`);
  if (start === -1) {
    throw new Error(`missing ${name}`);
  }
  const end = source.indexOf('\n};', start);
  return source.slice(start, end);
};

test('the decorated-config getters do not persist plugin settings', async () => {
  const source = await pluginsSource();

  const calls = ['getDecoratedConfig', 'getDecoratedKeymaps', 'getRuntimePluginCommands'].flatMap((name) =>
    bodyOf(source, name).includes('ensureRuntimeDefaultsPersisted') ? [name] : []
  );

  expect(calls).toEqual([]);
});

test('plugin IPC handlers require the process IPC and document owner at registration', async () => {
  const source = await pluginsSource();

  expect(source).not.toContain('ipcMain as _ipcMain');
  expect(source).not.toContain('rendererRequests(_ipcMain)');
  expect(source).toContain(
    "export function registerPluginIpcHandlers(ipc: Pick<IpcMain, 'handle'>, ownsDocument: RendererDocumentOwner): void"
  );
  expect(source).toContain('const requests = rendererRequests(ipc, ownsDocument);');
});
