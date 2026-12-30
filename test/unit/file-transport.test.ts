/** @file Reject malformed file responses and keep the packaged request schemas in sync. */
import {expect, mock, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {registerModuleMock} from '../testUtils/mock-module';

type FixtureReplies = {
  file: {directory: string; executable: boolean} | {kind: 'described'; directory: boolean; executable: boolean};
  bell: number | string;
};
const replies: FixtureReplies = {file: {directory: 'yes', executable: false}, bell: 42};
const inspect = mock(async (_path: string) => replies.file);
registerModuleMock('../../lib/transport/window-bridge', () => ({
  bridge: () => ({inspectOpenPath: inspect, openPermittedPath: inspect, readBell: async () => replies.bell})
}));

test('file commands reject invalid requests before dispatch and invalid responses on return', async () => {
  const {inspectOpenPath, openPermittedPath, readBell} = await import('../../lib/transport/file-transport');
  await expect(inspectOpenPath('')).rejects.toThrow();
  expect(inspect).not.toHaveBeenCalled();
  await expect(inspectOpenPath('/chosen')).rejects.toThrow();
  await expect(openPermittedPath('/chosen')).rejects.toThrow();
  expect(inspect).toHaveBeenCalledTimes(2);
  await expect(readBell()).rejects.toThrow();

  const validReply = {kind: 'described', directory: false, executable: true} as const;
  replies.file = validReply;
  replies.bell = 'AQI=';
  expect(await inspectOpenPath('/inspected')).toEqual(validReply);
  expect(await openPermittedPath('/opened')).toEqual(validReply);
  expect(inspect.mock.calls.slice(-2).map(([path]) => path)).toEqual(['/inspected', '/opened']);
  expect(await readBell()).toBe('AQI=');
});

test('the packaged main process uses the shared IPC request registry', () => {
  expect(readFileSync('app/ipc/commands.ts', 'utf8')).toBe(readFileSync('shared/src/ipc/requests.ts', 'utf8'));
});
