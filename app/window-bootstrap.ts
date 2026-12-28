/** @file Restrict synchronous bootstrap and file operations to the owning document. */
import {BrowserWindow, ipcMain} from 'electron';
import type {WebContents} from 'electron';
import {describeOpenFile} from './utils/describe-open-file';
import {readFile} from 'node:fs/promises';
import {release} from 'node:os';
import {ownsDocument} from './renderer-requests';
import {rendererEntries} from './renderer-entries';
import {getDecoratedConfig, getDeprecatedConfig} from './plugins';

import {openFileArguments} from './ipc/commands';
import {warnRenderer, fileErrorCategory, type RendererWarning} from './renderer-warning';
import {consumeOpenPermission} from './open-permissions';
export {permitOpen} from './open-permissions';

function profile(sender: WebContents) {
  const win = BrowserWindow.fromWebContents(sender);
  if (!win) throw new Error('Missing application window');
  return win.profileName;
}

/** Example: call once before creating windows, alongside clipboard registration. */
export function registerWindowBootstrap(warn: RendererWarning = warnRenderer) {
  ipcMain.on('window:bootstrap', (event, ...args: unknown[]) => {
    if (!ownsDocument(event) || args.length > 0) {
      warn('window:bootstrap', args.length > 0 ? 'invalid-arguments' : 'unregistered-document');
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
    if (!ownsDocument(event) || args.length > 0) {
      warn('window:bell', args.length > 0 ? 'invalid-arguments' : 'unregistered-document');
      return null;
    }
    const file = getDecoratedConfig(profile(event.sender)).bellSoundURL;
    if (!file) return null;
    try {
      const contents = await readFile(file);
      return contents.toString('base64');
    } catch (error) {
      warn('window:bell', fileErrorCategory(error));
      return null;
    }
  });
  ipcMain.handle('window:openFile', async (event, ...args: unknown[]) => {
    if (!ownsDocument(event)) {
      warn('window:openFile', 'unregistered-document');
      return null;
    }
    const request = openFileArguments.safeParse(args);
    if (!request.success) {
      warn('window:openFile', 'invalid-arguments');
      return null;
    }
    return consumeOpenPermission(
      event.sender,
      request.data[0],
      async (path) => {
        const result = await describeOpenFile(path);
        if (result.kind === 'described') return {directory: result.directory, executable: result.executable};
        warn('window:openFile', result.kind);
        return null;
      },
      warn
    );
  });
}
