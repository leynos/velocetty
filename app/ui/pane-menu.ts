/** @file Build native pane destinations from the renderer's ordered snapshot. */
import {z} from 'zod';
import type {MenuItemConstructorOptions} from 'electron';
import type {PaneMenu, PaneMove} from '@shared/types/common';

// Shell titles can contain mnemonic markers and control characters. Never
// treat them as accelerators or allow them to obscure the tab number.
const menuTitle = (title: string) =>
  title
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, 100)
    .replaceAll('&', '&&');

/** Omit Send to for a single tab. Selecting "2 — build" returns stable IDs. */
export function paneMenuItems(menu: PaneMenu, send: (move: PaneMove) => void): MenuItemConstructorOptions[] {
  const {uid, source, destinations} = menu;
  if (destinations.length === 0) return [];
  const submenu = destinations.map(({target, number, title}) => ({
    label: `${number} — ${menuTitle(title) || 'Terminal'}`,
    click: () => send({uid, source, target})
  }));
  return [{label: 'Send to', submenu}, {type: 'separator'}];
}

const destination = z.object({target: z.string().min(1), number: z.number().int().positive(), title: z.string()});

const snapshot = z.object({
  uid: z.string().min(1),
  source: z.string().min(1),
  selection: z.string(),
  destinations: z.array(destination)
});

/** Older renderers send only selected text, e.g. "log" opens the original menu. */
export function readPaneMenu(request: unknown, send: (move: PaneMove) => void) {
  const pane = snapshot.safeParse(request);
  if (pane.success) return {selection: pane.data.selection, sendTo: paneMenuItems(pane.data, send)};
  return {selection: z.string().catch('').parse(request), sendTo: []};
}
