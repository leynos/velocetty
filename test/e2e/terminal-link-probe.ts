/** @file Exercise selection and mouse reporting on mounted xterm links in Electron. */
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import {expect} from 'bun:test';

export const writeTerminalLink = (
  page: Page,
  output: string,
  pane = 0,
  select = false
): Promise<{x: number; y: number; away: number}> =>
  page
    .locator('.term_wrapper')
    .nth(pane)
    .evaluate(
      async (wrapper, {text, selectOther}) => {
        type Fiber = {stateNode?: {term?: Terminal}; return?: Fiber};
        type Core = {
          screenElement: HTMLElement;
          _renderService: {dimensions: {css: {cell: {width: number; height: number}}}};
        };
        const key = Object.getOwnPropertyNames(wrapper).find((name) => name.startsWith('__reactFiber$')) ?? '';
        // SAFETY: React's fibre chain is traversed only until an xterm instance is found.
        let fiber = Object.getOwnPropertyDescriptor(wrapper, key)?.value as Fiber | undefined;
        const terminalChain: Fiber[] = [];
        while (fiber) {
          terminalChain.push(fiber);
          fiber = fiber.return;
        }
        const terminal = terminalChain.map((node) => node.stateNode?.term).find((candidate) => candidate !== undefined);
        if (!terminal) throw new Error('Missing mounted xterm instance');
        if (selectOther) {
          await new Promise<void>((resolve) => terminal.write('\u001B[?1049l\r\nunrelated', resolve));
        }
        const reports: string[] = [];
        Object.defineProperty(wrapper, 'captureMouse', {
          configurable: true,
          value: async () => {
            const listener = terminal.onData((data) => reports.push(data));
            const mode = (value: string) => new Promise<void>((done) => terminal.write(value, done));
            await mode('\x1B[?1000h\x1B[?1006h');
            Object.defineProperty(wrapper, 'finishMouse', {
              configurable: true,
              value: async () => {
                listener.dispose();
                await mode('\x1B[?1000l\x1B[?1006l');
                return reports.join('');
              }
            });
          }
        });
        const buffer = terminal.buffer.active;
        const previousRow = buffer.baseY + buffer.cursorY;
        await new Promise<void>((resolve) => terminal.write(`\r\n${text}`, resolve));
        // The write can switch to the alternate screen.
        const activeBuffer = terminal.buffer.active;
        const linkRow = activeBuffer.baseY + activeBuffer.cursorY;
        Object.defineProperty(wrapper, 'readSelection', {value: () => terminal.getSelection(), configurable: true});
        if (selectOther) {
          terminal.select(0, previousRow, 9);
          terminal.options.rightClickSelectsWord = true;
        } else {
          // Keep shell redraws and cursor repaints below the synthetic link.
          await new Promise<void>((done) => terminal.write('\r\n\r\n', done));
        }
        // SAFETY: xterm 6.0.0 owns the same core used by the version-checked hit adapter.
        const core = (terminal as Terminal & {_core: Core})._core;
        const rect = core.screenElement.getBoundingClientRect();
        const cell = core._renderService.dimensions.css.cell;
        return {
          away: rect.top + rect.height / 2,
          x: rect.left + cell.width * 1.5,
          y: rect.top + (linkRow - activeBuffer.viewportY + 0.5) * cell.height
        };
      },
      {text: output, selectOther: select}
    );

/** Example: readSelection(page, 0) reads the first pane without changing focus. */
export const readSelection = (page: Page, pane: number) =>
  page
    .locator('.term_wrapper')
    .nth(pane)
    .evaluate((node) => Object.getOwnPropertyDescriptor(node, 'readSelection')?.value());

/** Drag over a plain URL, then ask xterm for SGR press and release reports. */
export async function exercisePointerInput(page: Page) {
  const point = await writeTerminalLink(page, 'https://example.org/drag');
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 48, point.y, {steps: 8});
  await page.mouse.up();
  expect(await readSelection(page, 0)).toContain('ttp');
  const pane = page.locator('.term_wrapper').first();
  await pane.evaluate((node) => Object.getOwnPropertyDescriptor(node, 'captureMouse')?.value());
  await page.mouse.click(point.x, point.y);
  const reports = await pane.evaluate((node) => Object.getOwnPropertyDescriptor(node, 'finishMouse')?.value());
  const [prefix, press, release] = reports.split('\x1B[<0;');
  expect(prefix).toBe('');
  expect(press).toMatch(/^\d+;\d+M$/);
  expect(release).toBe(press.replace(/M$/, 'm'));
}
