/** @file Provides the shell/file menu template for tab and pane actions. */
import type {MenuItemConstructorOptions} from 'electron';

import {makeMenuCommandExecutor, optionalAccelerator, type MenuCommandRunner} from './utils';
import {asCommandId} from '../../utils/shared-ids';

type ShellMenuTemplate = MenuItemConstructorOptions & {submenu: MenuItemConstructorOptions[]};

const shellMenu = (
  commandKeys: Record<string, string>,
  execCommand: MenuCommandRunner,
  profiles: string[]
): ShellMenuTemplate => {
  const isMac = process.platform === 'darwin';
  const execWithBrowserWindow = makeMenuCommandExecutor(execCommand);

  return {
    label: isMac ? 'Shell' : 'File',
    submenu: [
      {
        label: 'New Tab',
        ...optionalAccelerator(commandKeys['tab:new']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('tab:new'), focusedWindow);
        }
      },
      {
        label: 'New Window',
        ...optionalAccelerator(commandKeys['window:new']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('window:new'), focusedWindow);
        }
      },
      {
        type: 'separator'
      },
      {
        label: 'Split Down',
        ...optionalAccelerator(commandKeys['pane:splitDown']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('pane:splitDown'), focusedWindow);
        }
      },
      {
        label: 'Split Right',
        ...optionalAccelerator(commandKeys['pane:splitRight']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('pane:splitRight'), focusedWindow);
        }
      },
      {
        type: 'separator'
      },
      ...profiles.map(
        (profile): MenuItemConstructorOptions => ({
          label: profile,
          submenu: [
            {
              label: 'New Tab',
              ...optionalAccelerator(commandKeys[`tab:new:${profile}`]),
              click(_item, focusedWindow) {
                execWithBrowserWindow(asCommandId(`tab:new:${profile}`), focusedWindow);
              }
            },
            {
              label: 'New Window',
              ...optionalAccelerator(commandKeys[`window:new:${profile}`]),
              click(_item, focusedWindow) {
                execWithBrowserWindow(asCommandId(`window:new:${profile}`), focusedWindow);
              }
            },
            {
              type: 'separator'
            },
            {
              label: 'Split Down',
              ...optionalAccelerator(commandKeys[`pane:splitDown:${profile}`]),
              click(_item, focusedWindow) {
                execWithBrowserWindow(asCommandId(`pane:splitDown:${profile}`), focusedWindow);
              }
            },
            {
              label: 'Split Right',
              ...optionalAccelerator(commandKeys[`pane:splitRight:${profile}`]),
              click(_item, focusedWindow) {
                execWithBrowserWindow(asCommandId(`pane:splitRight:${profile}`), focusedWindow);
              }
            }
          ]
        })
      ),
      {
        type: 'separator'
      },
      {
        label: 'Close',
        ...optionalAccelerator(commandKeys['pane:close']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('pane:close'), focusedWindow);
        }
      },
      {
        label: isMac ? 'Close Window' : 'Quit',
        role: 'close',
        ...optionalAccelerator(commandKeys['window:close'])
      }
    ]
  };
};

export default shellMenu;
