/** @file Bind terminal context-menu Copy to the selection captured from the clicked pane. */
import type {MenuItemConstructorOptions} from 'electron';

/** Example: a Copy item bound to "source" writes "source" even after focus moves. */
export function bindSelectionCopy(
  items: readonly MenuItemConstructorOptions[],
  selection: string,
  writeText: (text: string) => void
): MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.role !== 'copy') return item;
    const {role: _role, ...copyItem} = item;
    return {...copyItem, label: 'Copy', click: () => writeText(selection)};
  });
}
