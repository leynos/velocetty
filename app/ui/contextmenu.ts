/**
 * @file Build context menus for terminal selections and captured link targets.
 * Link menus use the captured `LinkTarget`, not the live selection, and
 * `link-context-menu.ts` constructs their open and copy actions.
 */
import type {MenuItemConstructorOptions} from 'electron';
import type {LinkMenuCommand, LinkTarget} from '@shared/types/links';

import type {CommandDispatcher} from '../commands';
import {getProfiles} from '../config';
import editMenu from '../menus/menus/edit';
import shellMenu from '../menus/menus/shell';
import {getDecoratedKeymaps} from '../plugins';
import {linkMenuItems} from './link-context-menu';
import {bindSelectionCopy} from './selection-copy';

const separator: MenuItemConstructorOptions = {type: 'separator'};

const getCommandKeys = (keymaps: Record<string, string[]>) => {
  const commandKeys: Record<string, string> = {};
  for (const [command, keys] of Object.entries(keymaps)) {
    const firstKey = keys.at(0);
    if (firstKey !== undefined) {
      commandKeys[command] = firstKey;
    }
  }
  return commandKeys;
};

// only display cut/copy when there's a cursor selection
const filterCutCopy = (selection: string, menuItem: MenuItemConstructorOptions) => {
  if (/^cut$|^copy$/.test(menuItem.role!) && !selection) {
    return;
  }
  return menuItem;
};

const contextMenuTemplate = (
  selection: string,
  execCommand: CommandDispatcher,
  writeText: (text: string) => void,
  link?: Readonly<{target: LinkTarget; invoke: (command: LinkMenuCommand) => void}>
) => {
  if (link) return linkMenuItems(link.target, link.invoke);
  const commandKeys = getCommandKeys(getDecoratedKeymaps());
  const _shell = shellMenu(
    commandKeys,
    execCommand,
    getProfiles().map((p) => p.name)
  ).submenu;
  const _edit = bindSelectionCopy(
    editMenu(commandKeys, execCommand).submenu.filter(filterCutCopy.bind(null, selection)),
    selection,
    writeText
  );
  return [..._edit, separator, ..._shell].filter((menuItem) => !Object.hasOwn(menuItem, 'enabled') || menuItem.enabled);
};

export default contextMenuTemplate;
