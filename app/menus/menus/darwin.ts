// This menu label is overridden by OSX to be the appName
// The label is set to appName here so it matches actual behaviour
import {app} from 'electron';
import type {BrowserWindow, MenuItemConstructorOptions} from 'electron';
import type {CommandId} from '@shared/types/commands';
import {asCommandId} from '../../utils/shared-ids';
import {optionalAccelerator} from './utils';

const darwinMenu = (
  commandKeys: Record<string, string>,
  execCommand: (command: CommandId, focusedWindow?: BrowserWindow) => void,
  showAbout: () => void
): MenuItemConstructorOptions => {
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
        ...optionalAccelerator(commandKeys['window:preferences']),
        click() {
          execCommand(asCommandId('window:preferences'));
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
