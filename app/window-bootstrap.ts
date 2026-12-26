/** @file Restrict synchronous bootstrap and file operations to the owning document. */
import {BrowserWindow, ipcMain} from 'electron';
import type {WebContents} from 'electron';
import {readFile, stat} from 'node:fs/promises';
import {release} from 'node:os';
import {ownsDocument} from './renderer-requests';
import {rendererEntries} from './renderer-entries';
import {getDecoratedConfig, getDeprecatedConfig} from './plugins';

const opened = new WeakMap<WebContents, string>();
/** Example: only the window receiving an OS open event may inspect its path. */
export function permitOpen(contents: WebContents, file: string) {
  opened.set(contents, file);
}

function profile(sender: WebContents) {
  const win = BrowserWindow.fromWebContents(sender);
  if (!win) throw new Error('Missing application window');
  return win.profileName;
}

/** Example: call once before creating windows, alongside clipboard registration. */
export function registerWindowBootstrap() {
  ipcMain.on('window:bootstrap', (event, ...args: unknown[]) => {
    if (!ownsDocument(event) || args.length > 0) {
      event.returnValue = null;
      return;
    }
    const name = profile(event.sender);
    event.returnValue = {
      name,
      config: getDecoratedConfig(name),
      release: release(),
      entries: rendererEntries(),
      deprecated: getDeprecatedConfig()
    };
  });
  ipcMain.handle('window:bell', async (event, ...args: unknown[]) => {
    if (!ownsDocument(event) || args.length > 0) return null;
    const file = getDecoratedConfig(profile(event.sender)).bellSoundURL;
    if (!file) return null;
    try {
      const contents = await readFile(file);
      return contents.toString('base64');
    } catch {
      return null;
    }
  });
  ipcMain.handle('window:openFile', async (event, ...args: unknown[]) => {
    const file = opened.get(event.sender);
    if (!ownsDocument(event) || !file) return null;
    if (args.length !== 1 || args[0] !== file) return null;
    opened.delete(event.sender);
    try {
      const data = await stat(file);
      return {
        directory: data.isDirectory(),
        executable: data.isFile() && (process.platform === 'win32' || (data.mode & 0o111) !== 0)
      };
    } catch {
      return null;
    }
  });
}
