/**
 * @file Inspect xterm selection state in the packaged Settings regression.
 *
 * Selection is owned by the mounted xterm instance. The renderer-only probe
 * follows the same React fiber seam as the existing terminal-buffer reader.
 */
import {expect, type Page} from 'playwright/test';

import {readActiveTerminalBuffer} from '../e2e/electron-e2e-helpers';

type Grid = {cols: number; rows: number};
type TerminalSelection = {
  getSelection: () => string;
  selectAll: () => void;
  onResize: (listener: (grid: Grid) => void) => {dispose: () => void};
};

/** Locate the mounted xterm instance for selection and resize observations. */
const findTerminalInPage = (): TerminalSelection => {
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
    if (!('onResize' in value) || typeof value.onResize !== 'function') return false;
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

  return findSelection(initialFiberNode());
};

async function readSelection(page: Page, selectAll: boolean): Promise<string> {
  const terminal = await page.evaluateHandle(findTerminalInPage);
  try {
    return await terminal.evaluate((term, select) => {
      if (select) term.selectAll();
      return term.getSelection();
    }, selectAll);
  } finally {
    await terminal.dispose();
  }
}

/**
 * Observe the same xterm events Term forwards to resizeSession. For example,
 * `const stop = await observeTerminalResizes(page)` then `await stop()` returns
 * every intermediate grid, even if the final size matches the original.
 */
export async function observeTerminalResizes(page: Page) {
  const terminal = await page.evaluateHandle(findTerminalInPage);
  const observer = await terminal.evaluateHandle((term) => {
    const grids: Grid[] = [];
    const subscription = term.onResize(({cols, rows}) => grids.push({cols, rows}));
    return () => {
      subscription.dispose();
      return grids;
    };
  });
  await terminal.dispose();
  return async () => {
    try {
      return await observer.evaluate((stop) => stop());
    } finally {
      await observer.dispose();
    }
  };
}

const sentinel = 'SETTINGS_SELECTION_PRESERVATION_SENTINEL';
const paddedSentinel = `${sentinel}   `;

/** Check the real trailing spaces before using each selection as a baseline. */
export async function selectAllTerminalText(page: Page): Promise<string> {
  const selection = await readSelection(page, true);
  expect(selection.split(/\r?\n/)).toContain(paddedSentinel);
  return selection;
}

/** Reads the current xterm selection without changing it. */
export const readTerminalSelection = (page: Page): Promise<string> => readSelection(page, false);

/** Writes a unique terminal line and selects its scrollback before Settings opens. */
export async function seedTerminalSelection(page: Page, rows: number): Promise<{selection: string; sentinel: string}> {
  await page.locator('.xterm-helper-textarea').first().focus();
  // Empty viewport padding disappears on shrink. Fill a screen with real
  // lines, including explicit spaces that selectAll must preserve verbatim.
  await page.keyboard.type(
    `(i=${rows}; while [ "$i" -gt 0 ]; do echo row; i=$((i-1)); done); printf '${paddedSentinel}\\n'`
  );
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
