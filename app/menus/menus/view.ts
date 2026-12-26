/** @file Defines the View menu template for window and zoom commands. */
import type {MenuItemConstructorOptions} from 'electron';

import {makeMenuCommandExecutor, optionalAccelerator, type MenuCommandRunner} from './utils';
import {asCommandId} from '../../utils/shared-ids';

const viewMenu = (commandKeys: Record<string, string>, execCommand: MenuCommandRunner): MenuItemConstructorOptions => {
  const execWithBrowserWindow = makeMenuCommandExecutor(execCommand);

  return {
    label: 'View',
    submenu: [
      {
        label: 'Reload',
        ...optionalAccelerator(commandKeys['window:reload']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('window:reload'), focusedWindow);
        }
      },
      {
        label: 'Full Reload',
        ...optionalAccelerator(commandKeys['window:reloadFull']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('window:reloadFull'), focusedWindow);
        }
      },
      {
        label: 'Developer Tools',
        ...optionalAccelerator(commandKeys['window:devtools']),
        click: (_item, focusedWindow) => {
          execWithBrowserWindow(asCommandId('window:devtools'), focusedWindow);
        }
      },
      {
        type: 'separator'
      },
      {
        label: 'Reset Zoom Level',
        ...optionalAccelerator(commandKeys['zoom:reset']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('zoom:reset'), focusedWindow);
        }
      },
      {
        label: 'Zoom In',
        ...optionalAccelerator(commandKeys['zoom:in']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('zoom:in'), focusedWindow);
        }
      },
      {
        label: 'Zoom Out',
        ...optionalAccelerator(commandKeys['zoom:out']),
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('zoom:out'), focusedWindow);
        }
      }
    ]
  };
};

export default viewMenu;
