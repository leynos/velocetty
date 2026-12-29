/** @file Registers privileged clipboard commands used by the renderer. */
import {app, BrowserWindow, clipboard, ipcMain as _ipcMain} from 'electron';
import type {ClipboardItem} from 'electron';

import type {Osc52Mode} from '@shared/types/clipboard';
import type {IpcMainWithCommands} from '@shared/types/common';
import {isString} from './utils/runtime-guards';

import {readClipboardFilePaths} from './utils/clipboard-paths';
import type {ClipboardItemPort, ClipboardPort, ClipboardPayload} from './utils/clipboard-paths';

// SAFETY: `IpcMain` gained the channel-typed `handle` overload used here; the
// runtime object is Electron's IPC main process handle.
const ipcMain = _ipcMain as IpcMainWithCommands;

/**
 * Narrows an Electron clipboard type payload to the shapes the port can read.
 *
 * `getType` is typed as returning `unknown` because Electron hands back a
 * different runtime representation per MIME type: a `Blob` for the URI-list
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
const readClipboardItemType = async (item: ClipboardItem, type: string): Promise<ClipboardPayload | null> => {
  const payload = await item.getType(type);
  return isClipboardPayload(payload) ? payload : null;
};

/**
 * Adapts Electron's `clipboard` to the narrow port the parser consumes.
 *
 * Desktop clipboard contents are an untrusted boundary: the adapter validates
 * every entry against the port's payload contract so no `unknown` value
 * reaches the path parser.
 */
const clipboardPort: ClipboardPort = {
  read: async (): Promise<readonly ClipboardItemPort[]> =>
    clipboard.read().then((items) =>
      items.map((item) => ({
        types: item.types,
        getType: (type: string) => readClipboardItemType(item, type)
      }))
    )
};

/**
 * Registers clipboard IPC handlers.
 *
 * Electron 44 removed the renderer `clipboard` module (RFC 0019), so terminal
 * paste and quick-edit copy route through these main-process handlers.
 *
 * Example:
 * - `registerClipboardIpcHandlers()` makes `transport.invoke('clipboard.readFilePaths')`
 *   available to every renderer.
 */
export const registerClipboardIpcHandlers = () => {
  ipcMain.handle('clipboard.readFilePaths', () => readClipboardFilePaths(clipboardPort));
  ipcMain.handle('clipboard.readText', () => clipboard.readText());
  ipcMain.handle('clipboard.writeText', (_event, text) => clipboard.writeText(text));
  ipcMain.handle('clipboard.getSessionOsc52Mode', (event, uid) => {
    try {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) return 'off';
      if (!isString(uid) || uid.length === 0) {
        return 'off';
      }

      const session = window.sessions.get(uid);
      if (!session || !isString(session.profile)) {
        return 'off';
      }

      const profileExists = app.config.getConfig().profiles.some((profile) => profile.name === session.profile);
      if (!profileExists) {
        return 'off';
      }

      const mode = app.plugins.getDecoratedConfig(session.profile).osc52;
      return isOsc52Mode(mode) ? mode : 'off';
    } catch {
      // Clipboard access fails closed if a window, session, profile, or plug-in
      // cannot be resolved while the renderer is asking for permission.
      return 'off';
    }
  });
};

/** Accepts only values the restricted renderer bridge may return. */
const isOsc52Mode = (mode: unknown): mode is Osc52Mode => mode === 'off' || mode === 'write' || mode === 'ask';
