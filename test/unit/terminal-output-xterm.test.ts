/**
 * @file Check ordered output against the packaged terminal parser.
 * Feed chunks through the output path and compare parsed terminal state
 * so that a successful write cannot mask reordered output.
 */
import type {Terminal as XtermTerminal} from '@xterm/xterm';
import {expect, test} from 'bun:test';
import {setupHappyDom} from '../testUtils/happy-dom';
import {TerminalOutput} from '../../lib/utils/terminal-output';

const noop = () => {};
const grid = (term: XtermTerminal) => {
  const buffer = term.buffer.active;
  return Array.from({length: buffer.length}, (_, row) => {
    const line = buffer.getLine(row);
    return Array.from({length: term.cols}, (_, column) => {
      const cell = line?.getCell(column);
      return [cell?.getChars(), cell?.getWidth(), cell?.getFgColor(), cell?.getBgColor(), cell?.isBold()];
    });
  });
};

test('matches foreground cells, attributes, cursor, scrollback and terminal replies', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('@xterm/xterm');
    const control = new Terminal({cols: 20, rows: 4, allowProposedApi: true});
    const delayed = new Terminal({cols: 20, rows: 4, allowProposedApi: true});
    const a: string[] = [];
    const b: string[] = [];
    control.onData((data) => a.push(data));
    delayed.onData((data) => b.push(data));
    const data = '\x1B[31mred é😀\x1B[0m\r\nline1\r\nline2\r\nline3\r\nline4\x1B[2D!\x1B[6n';
    await new Promise<void>((resolve) => control.write(data, resolve));
    const output = new TerminalOutput();
    // Queue before attachment and split both escape sequences and UTF-16 pairs.
    for (let index = 0; index < data.length; index++) {
      const chunk = data.slice(index, index + 1);
      output.write({
        data: chunk,
        acknowledge: noop,
        source: {kind: 'offset', bytes: output.recordReceivedBytes(chunk)}
      });
    }
    let released = false;
    let entered: (release: () => void) => void = noop;
    const parserEntered = new Promise<() => void>((resolve) => {
      entered = resolve;
    });
    const stall = delayed.parser.registerOscHandler(
      316,
      () =>
        new Promise<boolean>((resolve) => {
          entered(() => {
            released = true;
            resolve(true);
          });
        })
    );
    delayed.write('\x1B]316;stall\x07');
    output.attach(delayed, document.createElement('div'));
    const release = await parserEntered;
    expect(b).toEqual([]);
    expect(released).toBe(false);
    release();
    stall.dispose();
    await new Promise<void>((resolve) => delayed.write('', resolve));
    expect(grid(delayed)).toEqual(grid(control));
    expect(delayed.buffer.active.cursorX).toBe(control.buffer.active.cursorX);
    expect(delayed.buffer.active.cursorY).toBe(control.buffer.active.cursorY);
    expect(a).toEqual(['\x1B[4;5R']);
    expect(b).toEqual(a);
    output.close();
    control.dispose();
    delayed.dispose();
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});
