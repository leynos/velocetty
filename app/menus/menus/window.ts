/** @file Builds the Window menu template for tab and pane navigation. */
import type {MenuItemConstructorOptions} from 'electron';

import {makeMenuCommandExecutor, optionalAccelerator, type MenuCommandRunner} from './utils';
import {asCommandId} from '../../utils/shared-ids';

const windowMenu = (
  commandKeys: Record<string, string>,
  execCommand: MenuCommandRunner
): MenuItemConstructorOptions => {
  const execWithBrowserWindow = makeMenuCommandExecutor(execCommand);

  // Generating tab:jump array
  const tabJump: MenuItemConstructorOptions[] = [];
  for (let i = 1; i <= 9; i++) {
    // 9 is a special number because it means 'last'
    const label = i === 9 ? 'Last' : `${i}`;
    tabJump.push({
      label,
      ...optionalAccelerator(commandKeys[`tab:jump:${label.toLowerCase()}`]),
      click: (_item, focusedWindow) => {
        execWithBrowserWindow(asCommandId(`tab:jump:${label.toLowerCase()}`), focusedWindow);
      }
    });
  }

  return {
    role: 'window',
    submenu: [
      {
        role: 'minimize',
        ...optionalAccelerator(commandKeys['window:minimize'])
      },
      {
        type: 'separator'
      },
      {
        // It's the same thing as clicking the green traffc-light on macOS
        role: 'zoom',
        ...optionalAccelerator(commandKeys['window:zoom'])
      },
      {
        label: 'Select Tab',
        submenu: [
          {
            label: 'Previous',
            ...optionalAccelerator(commandKeys['tab:prev']),
            click: (_item, focusedWindow) => {
              execWithBrowserWindow(asCommandId('tab:prev'), focusedWindow);
            }
          },
          {
            label: 'Next',
            ...optionalAccelerator(commandKeys['tab:next']),
            click: (_item, focusedWindow) => {
              execWithBrowserWindow(asCommandId('tab:next'), focusedWindow);
            }
          },
          {
            type: 'separator'
          },
          ...tabJump
        ]
      },
      {
        type: 'separator'
      },
      {
        label: 'Select Pane',
        submenu: [
          {
            label: 'Previous',
            ...optionalAccelerator(commandKeys['pane:prev']),
            click: (_item, focusedWindow) => {
              execWithBrowserWindow(asCommandId('pane:prev'), focusedWindow);
            }
          },
          {
            label: 'Next',
            ...optionalAccelerator(commandKeys['pane:next']),
            click: (_item, focusedWindow) => {
              execWithBrowserWindow(asCommandId('pane:next'), focusedWindow);
            }
          }
        ]
      },
      {
        type: 'separator'
      },
      {
        role: 'front'
      },
      {
        label: 'Toggle Always on Top',
        click: (_item, focusedWindow) => {
          execWithBrowserWindow(asCommandId('window:toggleKeepOnTop'), focusedWindow);
        }
      },
      {
        role: 'togglefullscreen',
        ...optionalAccelerator(commandKeys['window:toggleFullScreen'])
      }
    ]
  };
};

export default windowMenu;
