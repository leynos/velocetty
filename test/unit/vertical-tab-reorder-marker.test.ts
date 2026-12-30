/** @file Verify that an xterm resize can move intact scrollback into the viewport. */
import {expect, test} from 'bun:test';
import {setupHappyDom} from '../testUtils/happy-dom';

test('a preserved marker may leave scrollback when the viewport grows', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('@xterm/xterm');
    const terminal = new Terminal({cols: 20, rows: 4, allowProposedApi: true});
    try {
      const marker = 'TAB42';
      await new Promise<void>((resolve) => terminal.write(`\r\n${marker}${'\r\n'.repeat(7)}`, resolve));
      const history = terminal.buffer.active;
      const findMarker = (lineCount: number) =>
        Array.from({length: lineCount}, (_, index) => history.getLine(index)?.translateToString(true)).indexOf(marker);
      expect(findMarker(history.baseY)).toBeGreaterThanOrEqual(0);

      terminal.resize(20, 12);

      expect(terminal.buffer.active).toBe(history);
      expect(findMarker(history.baseY)).toBe(-1);
      expect(findMarker(history.length)).toBeGreaterThanOrEqual(0);

      terminal.clear();
      expect(findMarker(history.length)).toBe(-1);
    } finally {
      terminal.dispose();
    }
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});
