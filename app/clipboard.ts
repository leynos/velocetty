/** @file Registers privileged clipboard commands used by the renderer. */
import type {IpcMain, WebContents} from 'electron';

import {rendererRequests, type RendererDocumentOwner} from './renderer-requests';
import {resolveFileArguments, type ClipboardReport} from './utils/clipboard-arguments';
import {isString} from './utils/runtime-guards';
import type {DropSession} from './utils/foreground-shell';

import {readClipboardFilePaths, readClipboardSnapshot} from './utils/clipboard-paths';
import type {ClipboardItemPort, ClipboardPort, ClipboardPayload} from './utils/clipboard-paths';

/** Native clipboard item shape; object payloads are narrowed before parsing. */
export type NativeClipboardItem = Readonly<{
  types: readonly string[];
  getType(type: string): Promise<ClipboardPayload | object | null>;
}>;

/** Electron clipboard surface accepted by the adapter factory. */
export type NativeClipboardSource = Readonly<{
  read(): Promise<readonly NativeClipboardItem[]>;
  readText(): string | Promise<string>;
  writeText(text: string): void;
}>;

/** Clipboard operations used by registered IPC handlers. */
export type ClipboardAdapter = ClipboardPort &
  Readonly<{
    readText(): Promise<string>;
    writeText(text: string): void;
  }>;

/** The window state the file-paste command needs after an asynchronous read. */
export type ClipboardWindowPort = Readonly<{
  sessions: ReadonlyMap<string, DropSession>;
  isDestroyed(): boolean;
}>;

/** Runtime adapters supplied by the main-process composition root. */
export type ClipboardIpcPorts = Readonly<{
  clipboard: ClipboardAdapter;
  windowFromWebContents(sender: WebContents): ClipboardWindowPort | null;
  platform: NodeJS.Platform;
  foregroundExecutable(pid: number): string;
}>;

/**
 * Narrows an Electron clipboard type payload to the shapes the port can read.
 *
 * `getType` returns an object union because Electron hands back a different
 * runtime representation per MIME type: a `Blob` for the URI-list
 * type, a bookmark object for `electron application/bookmark`. This guard is
 * the single place that decides which of those the port accepts.
 */
const isClipboardPayload = (payload: unknown): payload is ClipboardPayload =>
  payload instanceof Blob || isString(payload);

/**
 * Reads one MIME type from an Electron clipboard entry.
 *
 * Reporting unreadable payloads as `null` keeps the port honest, so the caller
 * only ever sees payloads it can decode.
 */
const readClipboardItemType = async (item: NativeClipboardItem, type: string): Promise<ClipboardPayload | null> => {
  const payload = await item.getType(type);
  return isClipboardPayload(payload) ? payload : null;
};

/** Example: createClipboardAdapter(electron.clipboard) yields checked clipboard entries. */
export function createClipboardAdapter(source: NativeClipboardSource): ClipboardAdapter {
  return {
    read: async (): Promise<readonly ClipboardItemPort[]> => {
      const items = await source.read();
      return items.map((item) => ({
        types: item.types,
        getType: (type: string) => readClipboardItemType(item, type)
      }));
    },
    readText: async () => source.readText(),
    writeText: (text) => source.writeText(text)
  };
}

const report: ClipboardReport = (reason, shell) => console.warn('[Clipboard] Refused file paste', {reason, shell});

/**
 * Registers clipboard IPC handlers.
 *
 * Electron 44 removed the renderer `clipboard` module (RFC 0019), so terminal
 * paste and quick-edit copy route through these main-process handlers.
 *
 * @param ipc - The process IPC handle supplied by the composition root.
 * @param ownsDocument - The registered-document ownership check for this process.
 * @param ports - Clipboard, window, platform and foreground-process adapters.
 *
 * Example:
 * - `registerClipboardIpcHandlers(ipcMain, ownsDocument, ports)` registers
 *   handlers without binding Electron's process globals in this module.
 */
export const registerClipboardIpcHandlers = (
  ipc: Pick<IpcMain, 'handle'>,
  ownsDocument: RendererDocumentOwner,
  ports: ClipboardIpcPorts
) => {
  const requests = rendererRequests(ipc, ownsDocument);
  requests.handle('clipboard.readFileArguments', async (event, uid) => {
    const window = ports.windowFromWebContents(event.sender);
    if (!window) {
      report('missing-window', 'unknown');
      return '';
    }
    if (!isString(uid) || uid.length === 0) {
      report('invalid-uid', 'unknown');
      return '';
    }
    const result = await resolveFileArguments(
      {
        platform: ports.platform,
        foregroundExecutable: ports.foregroundExecutable,
        sessionFor: (id) => window.sessions.get(id),
        isLive: () => !window.isDestroyed(),
        read: () => readClipboardSnapshot(ports.clipboard)
      },
      uid
    );
    if (result.kind === 'refused') {
      report(result.reason, result.shell);
      return '';
    }
    if (result.kind === 'none') return null;
    return result.text.length === 0 ? null : result.text;
  });
  requests.handle('clipboard.readFilePaths', () => readClipboardFilePaths(ports.clipboard));
  requests.handle('clipboard.readText', () => ports.clipboard.readText());
  requests.handle('clipboard.writeText', (_event, text) => ports.clipboard.writeText(text));
};
