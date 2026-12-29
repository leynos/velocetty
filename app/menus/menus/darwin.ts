// This menu label is overridden by OSX to be the appName
// The label is set to appName here so it matches actual behaviour
import {app} from 'electron';
import type {BrowserWindow, MenuItemConstructorOptions} from 'electron';
import type {CommandId} from '@shared/types/commands';
import {asCommandId} from '../../utils/shared-ids';
import {makeMenuCommandExecutor} from './utils';

const darwinMenu = (
  commandKeys: Record<string, string>,
  execCommand: (command: CommandId, focusedWindow?: BrowserWindow) => void,
  showAbout: () => void
): MenuItemConstructorOptions => {
  const execWithBrowserWindow = makeMenuCommandExecutor(execCommand);

  return {
    label: `${app.name}`,
    submenu: [
      {
        label: 'About Hyper',
        click() {
          showAbout();
        }
      },
      {
        type: 'separator'
      },
      {
        label: 'Preferences...',
        accelerator: commandKeys['window:preferences'],
        click(_item, focusedWindow) {
          execWithBrowserWindow(asCommandId('window:preferences'), focusedWindow);
        }
      },
      {
        type: 'separator'
      },
      {
        role: 'services',
        submenu: []
      },
      {
        type: 'separator'
      },
      {
        role: 'hide'
      },
      {
        role: 'hideOthers'
      },
      {
        role: 'unhide'
      },
      {
        type: 'separator'
      },
      {
        role: 'quit'
      }
    ]
  };
};

export default darwinMenu;
