/** @file Builds link-only menu entries bound to a captured destination.
 * Supply app/ui/contextmenu.ts with actions for the target captured at menu
 * opening. Send the chosen command to the renderer dispatcher.
 */
import type {MenuItemConstructorOptions} from 'electron';
import type {LinkMenuCommand, LinkTarget} from '@shared/types/links';

/**
 * Builds actions for the destination fixed when the menu opens.
 *
 * @example An anchor produces Open, Copy URL, and Copy link text; a plain URL
 * produces the first two actions.
 */
export const linkMenuItems = (
  link: LinkTarget,
  invoke: (command: LinkMenuCommand) => void
): MenuItemConstructorOptions[] => [
  {label: 'Open', click: () => invoke({id: 'link.open', args: {url: link.url}})},
  {label: 'Copy URL', click: () => invoke({id: 'link.copyUrl', args: {url: link.url}})},
  ...(link.kind === 'anchor'
    ? [{label: 'Copy link text', click: () => invoke({id: 'link.copyText', args: {text: link.text}})}]
    : [])
];
