/** @file Bind privileged commands to the registered application document. */
import type {IpcMain, IpcMainInvokeEvent, WebContents} from 'electron';
import type {IpcCommands} from '@shared/types/common';
import {requestSchemas} from './ipc/commands';

import {warnRenderer, type RendererWarning} from './renderer-warning';

const documents = new WeakMap<WebContents, string>();

/** Example: register the expected file URL before loading the application. */
export function registerRenderer(contents: WebContents, url: string) {
  documents.set(contents, url);
}

/** Example: a subframe sharing a window cannot act for its parent. */
export function ownsDocument({sender, senderFrame}: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) {
  return Boolean(senderFrame && senderFrame === sender.mainFrame && senderFrame.url === documents.get(sender));
}

/** Example: rendererRequests(ipcMain).handle('clipboard.readText', readText). */
export function rendererRequests(ipc: IpcMain, warn: RendererWarning = warnRenderer) {
  return {
    handle<K extends keyof IpcCommands>(
      channel: K,
      run: (
        event: IpcMainInvokeEvent,
        ...args: Parameters<IpcCommands[K]>
      ) => ReturnType<IpcCommands[K]> | Promise<ReturnType<IpcCommands[K]>>
    ) {
      ipc.handle(channel, (event, ...args: unknown[]) => {
        if (!ownsDocument(event)) {
          warn(channel, 'unregistered-document');
          throw new Error('Unrecognized renderer');
        }
        const result = requestSchemas[channel].safeParse(args);
        if (!result.success) {
          warn(channel, 'invalid-arguments');
          throw new TypeError('Invalid command arguments');
        }
        // SAFETY: Each tuple is checked by its channel schema. The settings handlers
        // narrow their opaque target and JSON payload before accessing the service.
        return run(event, ...(result.data as Parameters<IpcCommands[K]>));
      });
    }
  };
}
