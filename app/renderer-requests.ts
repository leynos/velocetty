/** @file Bind privileged commands to the registered application document. */
import type {IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents} from 'electron';
import type {IpcCommands} from '@shared/types/common';
import {requestSchemas} from './ipc/commands';

import {warnRenderer, type RendererWarning} from './renderer-warning';

/** The document identity carried by an Electron main-process IPC event. */
export type RendererDocumentEvent = Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>;

/** A port that decides whether one IPC event came from a registered document. */
export type RendererDocumentOwner = (event: RendererDocumentEvent) => boolean;

/** The process-scoped document registry supplied by the main composition root. */
export type RendererDocumentRegistry = Readonly<{
  registerRenderer(contents: WebContents, url: string): void;
  ownsDocument: RendererDocumentOwner;
}>;

/** Creates document ownership state for one main-process composition. */
export function createRendererDocumentRegistry(): RendererDocumentRegistry {
  const documents = new WeakMap<WebContents, string>();
  return {
    registerRenderer(contents, url) {
      documents.set(contents, url);
    },
    ownsDocument({sender, senderFrame}) {
      return Boolean(senderFrame && senderFrame === sender.mainFrame && senderFrame.url === documents.get(sender));
    }
  };
}

/** Example: rendererRequests(ipcMain, ownsDocument).handle('clipboard.readText', readText). */
export function rendererRequests(
  ipc: Pick<IpcMain, 'handle'>,
  ownsDocument: RendererDocumentOwner,
  warn: RendererWarning = warnRenderer
) {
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
          warn(channel, 'unregistered-document', event.sender.id);
          throw new Error('Unrecognized renderer');
        }
        const result = requestSchemas[channel].safeParse(args);
        if (!result.success) {
          warn(channel, 'invalid-arguments', event.sender.id);
          throw new TypeError('Invalid command arguments');
        }
        // SAFETY: Each tuple is checked by its channel schema. The settings handlers
        // narrow their opaque target and JSON payload before accessing the service.
        return run(event, ...(result.data as Parameters<IpcCommands[K]>));
      });
    }
  };
}
