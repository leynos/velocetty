/**
 * @file Normalize configured and decorated keymaps into shortcut lists.
 * Configuration loading and plug-in decoration call mapKeys to expand
 * numbered commands such as `tab:jump:prefix` and replace legacy `cmd` keys.
 */
const generatePrefixedCommand = (command: string, shortcuts: string[]) => {
  const result: Record<string, string[]> = {};
  const baseCmd = command.replace(/:prefix$/, '');
  for (let i = 1; i <= 9; i++) {
    // 9 is a special number because it means 'last'
    const index = i === 9 ? 'last' : i;
    const prefixedShortcuts = shortcuts.map((shortcut) => `${shortcut}+${i}`);
    result[`${baseCmd}:${index}`] = prefixedShortcuts;
  }

  return result;
};

const mapKeys = (config: Record<string, string[] | string>) => {
  const keymap: Record<string, string[]> = {};
  for (const [command, shortcutConfig] of Object.entries(config)) {
    if (!command) {
      continue;
    }
    // We can have different keys for a same command.
    const shortcuts = Array.isArray(shortcutConfig) ? shortcutConfig : [shortcutConfig];
    const fixedShortcuts: string[] = [];
    shortcuts.forEach((shortcut) => {
      let newShortcut = shortcut;
      if (newShortcut.includes('cmd')) {
        // Mousetrap use `command` and not `cmd`
        console.warn('Your config use deprecated `cmd` in key combination. Please use `command` instead.');
        newShortcut = newShortcut.replace('cmd', 'command');
      }
      fixedShortcuts.push(newShortcut);
    });

    if (command.endsWith(':prefix')) {
      Object.assign(keymap, generatePrefixedCommand(command, fixedShortcuts));
      continue;
    }

    keymap[command] = fixedShortcuts;
  }
  return keymap;
};

export default mapKeys;
