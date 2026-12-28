/**
 * @file Inspect xterm selection state in the packaged Settings regression.
 *
 * Selection is owned by the mounted xterm instance. The renderer-only probe
 * follows the same React fiber seam as the existing terminal-buffer reader.
 */
import {expect, type Page} from 'playwright/test';

import {readActiveTerminalBuffer} from '../e2e/electron-e2e-helpers';

/** Reads or selects the mounted xterm text through its renderer instance. */
const readTerminalSelectionInPage = (selectAll: boolean): string => {
  type TerminalSelection = {getSelection: () => string; selectAll: () => void};
  type FiberNode = {return?: unknown; stateNode?: unknown};
  type FiberTermState = {term?: unknown};
  const wrapper = document.querySelector('.term_wrapper');
  if (!wrapper) throw new Error('Missing active terminal wrapper');

  const fiberKey = Object.getOwnPropertyNames(wrapper).find((key) => key.startsWith('__reactFiber$'));
  if (!fiberKey) throw new Error('Missing React fiber on active terminal wrapper');

  const isRendererObject = (value: unknown): value is object =>
    value !== wrapper && typeof value === 'object' && value !== null;
  const isFiberNode = (value: unknown): value is FiberNode =>
    isRendererObject(value) && ('stateNode' in value || 'return' in value);
  const isTerminalSelection = (value: unknown): value is TerminalSelection => {
    if (!isRendererObject(value)) return false;
    if (!('getSelection' in value) || !('selectAll' in value)) return false;
    return typeof value.getSelection === 'function' && typeof value.selectAll === 'function';
  };
  const selectionFromFiber = (fiber: FiberNode): TerminalSelection | undefined => {
    // SAFETY: React fiber state is opaque to the renderer's typings; the
    // terminal value is parsed by `isTerminalSelection` before it is used.
    const stateNode = fiber.stateNode as FiberTermState | undefined;
    const candidate = stateNode?.term;
    return isTerminalSelection(candidate) ? candidate : undefined;
  };
  const initialFiberNode = (): FiberNode => {
    const initialNode = Object.getOwnPropertyDescriptor(wrapper, fiberKey)?.value;
    if (!isFiberNode(initialNode)) throw new Error('Cannot read active terminal component');
    return initialNode;
  };
  const findSelection = (initialNode: FiberNode): TerminalSelection => {
    let node: FiberNode | undefined = initialNode;
    for (let depth = 0; node && depth < 80; depth += 1) {
      const selection = selectionFromFiber(node);
      if (selection) return selection;
      node = isFiberNode(node.return) ? node.return : undefined;
    }
    throw new Error('Active xterm selection API was not found');
  };

  const terminal = findSelection(initialFiberNode());
  if (selectAll) terminal.selectAll();
  return terminal.getSelection();
};

/** Selects the current terminal buffer and returns the selected text. */
export const selectAllTerminalText = (page: Page): Promise<string> => page.evaluate(readTerminalSelectionInPage, true);

/** Reads the current xterm selection without changing it. */
export const readTerminalSelection = (page: Page): Promise<string> => page.evaluate(readTerminalSelectionInPage, false);

/** Writes a unique terminal line and selects its scrollback before Settings opens. */
export async function seedTerminalSelection(page: Page): Promise<{selection: string; sentinel: string}> {
  const sentinel = 'SETTINGS_SELECTION_PRESERVATION_SENTINEL';
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type(`echo ${sentinel}`);
  await page.keyboard.press('Enter');
  await expect
    .poll(
      async () => {
        const lines = await readActiveTerminalBuffer(page, {lineLimit: 80});
        return lines.some((line) => line.trim() === sentinel);
      },
      {timeout: 12_000}
    )
    .toBe(true);
  return {selection: await selectAllTerminalText(page), sentinel};
}
