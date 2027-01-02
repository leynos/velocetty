/** @file Defines the Edit menu template and command bindings. */
import type {MenuItemConstructorOptions} from 'electron';

import {makeMenuCommandExecutor, optionalAccelerator, type MenuCommandRunner} from './utils';
import {asCommandId} from '../../utils/shared-ids';

const editMenu = (commandKeys: Record<string, string>, execCommand: MenuCommandRunner) => {
  const execWithBrowserWindow = makeMenuCommandExecutor(execCommand);

  const submenu: MenuItemConstructorOptions[] = [
    {
      label: 'Undo',
      ...optionalAccelerator(commandKeys['editor:undo']),
      enabled: false
    },
    {
      label: 'Redo',
      ...optionalAccelerator(commandKeys['editor:redo']),
      enabled: false
    },
    {
      type: 'separator'
    },
    {
      label: 'Cut',
      ...optionalAccelerator(commandKeys['editor:cut']),
      enabled: false
    },
    {
      role: 'copy',
      ...optionalAccelerator(commandKeys['editor:copy']),
      registerAccelerator: true
    },
    {
      role: 'paste',
      ...optionalAccelerator(commandKeys['editor:paste']),
      registerAccelerator: true
    },
    {
      label: 'Select All',
      ...optionalAccelerator(commandKeys['editor:selectAll']),
      click(_item, focusedWindow) {
        execWithBrowserWindow(asCommandId('editor:selectAll'), focusedWindow);
      }
    },
    {
      type: 'separator'
    },
    {
      label: 'Move to...',
      submenu: [
        {
          label: 'Previous word',
          ...optionalAccelerator(commandKeys['editor:movePreviousWord']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:movePreviousWord'), focusedWindow);
          }
        },
        {
          label: 'Next word',
          ...optionalAccelerator(commandKeys['editor:moveNextWord']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:moveNextWord'), focusedWindow);
          }
        },
        {
          label: 'Line beginning',
          ...optionalAccelerator(commandKeys['editor:moveBeginningLine']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:moveBeginningLine'), focusedWindow);
          }
        },
        {
          label: 'Line end',
          ...optionalAccelerator(commandKeys['editor:moveEndLine']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:moveEndLine'), focusedWindow);
          }
        }
      ]
    },
    {
      label: 'Delete...',
      submenu: [
        {
          label: 'Previous word',
          ...optionalAccelerator(commandKeys['editor:deletePreviousWord']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:deletePreviousWord'), focusedWindow);
          }
        },
        {
          label: 'Next word',
          ...optionalAccelerator(commandKeys['editor:deleteNextWord']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:deleteNextWord'), focusedWindow);
          }
        },
        {
          label: 'Line beginning',
          ...optionalAccelerator(commandKeys['editor:deleteBeginningLine']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:deleteBeginningLine'), focusedWindow);
          }
        },
        {
          label: 'Line end',
          ...optionalAccelerator(commandKeys['editor:deleteEndLine']),
          click(_item, focusedWindow) {
            execWithBrowserWindow(asCommandId('editor:deleteEndLine'), focusedWindow);
          }
        }
      ]
    },
    {
      type: 'separator'
    },
    {
      label: 'Clear Buffer',
      ...optionalAccelerator(commandKeys['editor:clearBuffer']),
      click(_item, focusedWindow) {
        execWithBrowserWindow(asCommandId('editor:clearBuffer'), focusedWindow);
      }
    },
    {
      label: 'Search',
      ...optionalAccelerator(commandKeys['editor:search']),
      click(_item, focusedWindow) {
        execWithBrowserWindow(asCommandId('editor:search'), focusedWindow);
      }
    }
  ];

  if (process.platform !== 'darwin') {
    submenu.push(
      {type: 'separator'},
      {
        label: 'Preferences...',
        ...optionalAccelerator(commandKeys['window:preferences']),
        click() {
          execWithBrowserWindow(asCommandId('window:preferences'));
        }
      }
    );
  }

  return {
    label: 'Edit',
    submenu
  };
};

export default editMenu;
