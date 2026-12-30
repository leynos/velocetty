/**
 * @file Check the isolated preload and IPC schema contracts during type checking.
 * The type-only reference includes the preload implementation without running Electron.
 */
import type {IpcMain} from 'electron';
import {rendererRequests, type RendererDocumentOwner} from '../../app/renderer-requests';
import {expect, test} from 'bun:test';
import type {RendererBridge} from '@shared/ipc/bridge';
import {asSessionId, type IpcCommands, type MainEvents} from '@shared/types/common';
import {requestSchemas} from '../../app/ipc/commands';

type Preload = typeof import('../../preload/index');
type SameKeys<A, B> = {[K in keyof A | keyof B]: K extends keyof A & keyof B ? true : false}[
  | keyof A
  | keyof B] extends true
  ? true
  : false;
const commandsMatch: SameKeys<RendererBridge['commands'], IpcCommands> = true;
const schemasMatch: SameKeys<typeof requestSchemas, IpcCommands> = true;

function contract(bridge: RendererBridge, preload: Preload) {
  bridge.events.data({uid: null, data: 'hello'});
  bridge.events.close();
  // @ts-expect-error Input events need a payload.
  bridge.events.data();
  // @ts-expect-error Input data must be a string.
  bridge.events.data({uid: null, data: 4});
  // @ts-expect-error Closing a window has no payload.
  bridge.events.close(null);
  const {getPaths, ...rest} = bridge.commands;
  // @ts-expect-error A preload cannot omit a declared command.
  const incomplete: RendererBridge = {...bridge, commands: rest};
  const invalid: MainEvents['data'] = {
    uid: asSessionId('00000000-0000-4000-8000-000000000001'),
    data: 'file',
    // @ts-expect-error Only boolean or executable escape modes are supported.
    escaped: 'insert'
  };
  return {getPaths, incomplete, invalid, preload};
}

function handlerContract(ipc: IpcMain, ownsDocument: RendererDocumentOwner) {
  const requests = rendererRequests(ipc, ownsDocument);
  requests.handle('clipboard.writeText', (_event, text: string) => {
    void text;
  });
  // @ts-expect-error Unknown channels are outside the command registry.
  requests.handle('clipboard.unknown', () => {});
  // @ts-expect-error Clipboard text must be a string.
  requests.handle('clipboard.writeText', (_event, _text: number) => {});
  // @ts-expect-error A text read cannot return a number.
  requests.handle('clipboard.readText', () => 123);
}

test('the command and schema keys match the isolated preload contract', () => {
  expect([commandsMatch, schemasMatch]).toEqual([true, true]);
  expect(requestSchemas).toHaveProperty('getPaths');
  void contract;
  void handlerContract;
});
