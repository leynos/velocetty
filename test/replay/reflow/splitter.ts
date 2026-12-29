/**
 * @file Exercise the production mouse drag through a sequence of settled pane widths.
 * The read-only fit proposal uses the live pane and renderer metrics independently
 * of the current grid and PTY notification. The controller never calls term.resize.
 */
import type {Page} from 'playwright';
import {waitForFit} from '../pty-fit';
import {defaultPtyTimeouts} from '../pty-options';
import {originalPane} from './browser';
import {boundFit} from './fit';

const divider = 'hr[aria-label="Resize panes"]';
type FitAddon = {proposeDimensions?: () => {cols: number; rows: number} | undefined};

/** Example: page.evaluate(probeFit) measures the grid that fits the original terminal's parent. */
function probeFit() {
  const {term} = globalThis.__baudProbe;
  // SAFETY: isolate private add-on discovery here. Call only the public,
  // non-mutating fit proposal and reject absent or unmeasurable panes.
  const mounted = term as typeof term & {_addonManager: {_addons: {instance: FitAddon}[]}};
  const addon = mounted._addonManager._addons.find((item) => Boolean(item.instance.proposeDimensions));
  const fit = addon?.instance.proposeDimensions?.();
  const element = term.element;
  if (!element) throw new Error('Missing terminal');
  const parent = element.parentElement;
  if (!parent) throw new Error('Terminal parent missing');
  const pane = parent.getBoundingClientRect();
  const screen = element.querySelector('.xterm-screen');
  return {
    fit,
    paneWidth: pane.width,
    paneHeight: pane.height,
    screenWidth: screen?.getBoundingClientRect().width,
    columns: term.cols
  };
}

/** Example: readFit(page) rejects an unavailable fit proposal before moving the divider. */
export async function readFit(page: Page) {
  const {fit, paneWidth, paneHeight, screenWidth, columns} = await page.evaluate(probeFit);
  if (!fit) throw new Error('No fitted grid');
  if (!paneWidth || !paneHeight) throw new Error('No measurable pane');
  if (!screenWidth) throw new Error('No measurable screen');
  return {columns: fit.cols, rows: fit.rows, paneWidth, paneHeight, cellWidth: screenWidth / columns};
}
export type FittedGrid = Awaited<ReturnType<typeof readFit>>;

async function waitForPane(page: Page, phase: string) {
  await boundFit(phase, () => waitForFit(page, defaultPtyTimeouts.fitDebounceMs));
}

/** Example: prepareSplitter(page) creates one split for both buffer gestures. */
export async function prepareSplitter(page: Page) {
  await page.keyboard.press('Control+Shift+D');
  await page.locator(divider).waitFor({state: 'attached', timeout: 10_000});
  await page.locator(`${originalPane} textarea.xterm-helper-textarea`).focus();
  await waitForPane(page, 'before drag');
  return readFit(page);
}

/** Example: releasedFit(page) waits for the release handler and measures without moving the divider. */
export async function releasedFit(page: Page) {
  await waitForPane(page, 'after release');
  return readFit(page);
}

async function beginDrag(page: Page) {
  const handle = await page.locator(divider).evaluateHandle((element) => {
    if (element.getAttribute('aria-orientation') !== 'vertical') throw new Error('Expected a vertical divider');
    const box = element.getBoundingClientRect();
    const x = box.x + box.width / 2;
    // Xvfb can re-centre the unpressed pointer during capture. Keep those
    // movements out of this synthetic held-button gesture.
    const controller = new AbortController();
    globalThis.addEventListener(
      'mousemove',
      (event) => {
        if (event instanceof MouseEvent && event.buttons === 0) event.stopImmediatePropagation();
      },
      {capture: true, signal: controller.signal}
    );
    element.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, buttons: 1, clientX: x, clientY: box.y}));
    return {x, controller};
  });
  return handle;
}

/** Example: beginSplitter(page) grabs the existing divider for one buffer's width cycle. */
export async function beginSplitter(page: Page) {
  const handle = await beginDrag(page);
  let x = await handle.evaluate((drag) => drag.x);
  const move = async (columns: number) => {
    let fit = await readFit(page);
    for (let attempt = 0; attempt < 4 && fit.columns !== columns; attempt++) {
      x += (columns - fit.columns) * fit.cellWidth;
      await page.evaluate(
        (clientX) => globalThis.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, buttons: 1, clientX})),
        x
      );
      await waitForPane(page, `during drag to ${columns} columns`);
      fit = await readFit(page);
    }
    return fit;
  };
  const release = async () => {
    try {
      await handle.evaluate(({controller}) => {
        controller.abort();
        globalThis.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
      });
    } finally {
      await handle.dispose();
    }
  };
  return {move, release};
}
