/** @file Bind Playwright and Electron operations to one palette probe without exposing browser handles to policy. */
import {activeTerminalHandle} from '../testUtils/terminal-observer';
import {liveContexts} from './contexts';
import {detectRenderer} from './filmstrip-queries';
import {hide} from './surfaces';
import type {Probe} from './launch';
import type {PaletteBrowser} from './palette';

type TerminalHandle = Awaited<ReturnType<typeof activeTerminalHandle>>;

async function paint(handle: TerminalHandle, data: string) {
  return handle.evaluate(async (mounted, text) => {
    // SAFETY: activeTerminalHandle resolves the mounted xterm, including its write and cell APIs.
    const term = mounted as typeof globalThis.__baudProbe.term & typeof mounted;
    await new Promise<void>((resolve) => term.write(text, resolve));
  }, data);
}

async function readCells(handle: TerminalHandle) {
  return handle.evaluate(async (mounted) => {
    // SAFETY: The mounted handle exposes xterm's public cell API.
    const term = mounted as typeof globalThis.__baudProbe.term & typeof mounted;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const line = term.buffer.active.getLine(term.buffer.active.baseY);
    const cells = Array.from({length: 5}, (_, index) => {
      const cell = line?.getCell(index);
      if (!cell) throw new Error('Missing palette cell');
      return {
        chars: cell.getChars(),
        background: cell.getBgColor(),
        foreground: cell.getFgColor(),
        bold: Boolean(cell.isBold()),
        inverse: Boolean(cell.isInverse()),
        isBgPalette: cell.isBgPalette(),
        isFgPalette: cell.isFgPalette(),
        isBgRGB: cell.isBgRGB()
      };
    });
    // The screenshot can be cropped. Measure the entire mounted surface
    // independently, in device pixels, for this pane and this capture.
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) throw new Error('Missing palette screen');
    const cellWidth = Math.round((screen.getBoundingClientRect().width * devicePixelRatio) / term.cols);
    return {cells, cellWidth};
  });
}

/** Example: use the active pane for reads while preserving the original handle for the return check. */
export function paletteBrowser({page, app}: Pick<Probe, 'page' | 'app'>): PaletteBrowser<TerminalHandle> {
  return {
    activeTerminalHandle: () => activeTerminalHandle(page),
    sameTerminal: (term, original) => term.evaluate((active, previous) => active === previous, original),
    dispose: (term) => term.dispose(),
    liveContexts: () => liveContexts(page),
    hide: (mode) => hide(page, app, mode),
    detectRenderer: () => detectRenderer(page),
    paint,
    readCells,
    screenshot: () => page.locator('.term_active .xterm-screen').first().screenshot(),
    decode: (picture) =>
      app.evaluate(({nativeImage}, encoded) => {
        const decoded = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
        return {...decoded.getSize(), bitmap: decoded.toBitmap().toString('base64')};
      }, picture.toString('base64'))
  };
}
