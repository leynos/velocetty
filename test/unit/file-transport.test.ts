/** @file Reject malformed file responses and keep the packaged request schemas in sync. */
import {expect, mock, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {registerModuleMock} from '../testUtils/mock-module';

const inspect = mock(async () => ({directory: 'yes', executable: false}));
registerModuleMock('../../lib/transport/window-bridge', () => ({
  bridge: () => ({inspectOpenPath: inspect, openPermittedPath: inspect, readBell: async () => 42})
}));

test('file commands reject invalid requests before dispatch and invalid responses on return', async () => {
  const {inspectOpenPath, openPermittedPath, readBell} = await import('../../lib/transport/file-transport');
  await expect(inspectOpenPath('')).rejects.toThrow();
  expect(inspect).not.toHaveBeenCalled();
  await expect(inspectOpenPath('/chosen')).rejects.toThrow();
  await expect(openPermittedPath('/chosen')).rejects.toThrow();
  expect(inspect).toHaveBeenCalledTimes(2);
  await expect(readBell()).rejects.toThrow();
});

test('the packaged main process uses the shared IPC request registry', () => {
  expect(readFileSync('app/ipc/commands.ts', 'utf8')).toBe(readFileSync('shared/src/ipc/requests.ts', 'utf8'));
});
