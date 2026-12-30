/** @file Verify real xterm OSC parsing reaches the session progress adapter. */
import type {Terminal as XtermTerminal} from '@xterm/xterm';
import {expect, test} from 'bun:test';
import {attachProgress} from '../../lib/progress/progress-adapter';
import type {ProgressHandle} from '../../lib/progress/progress-adapter';
import type {ProgressReport} from '../../shared/src/types/progress';
import {setupHappyDom} from '../testUtils/happy-dom';

const write = (term: XtermTerminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 60));

test('parses OSC 9;4, transfers ownership on remount and cancels disposal', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  let term: XtermTerminal | undefined;
  let handle: ProgressHandle | undefined;
  try {
    const {Terminal} = await import('@xterm/xterm');
    term = new Terminal({cols: 20, rows: 4});
    const first: (ProgressReport | null)[] = [];
    const second: (ProgressReport | null)[] = [];
    handle = attachProgress(term, (report) => first.push(report));
    await write(term, '\x1B]9;4;1;35\x07');
    await settle();
    expect(first).toEqual([{kind: 'normal', value: 35}]);
    await write(term, '\x1B]9;4;;35\x07');
    await settle();
    expect(first).toEqual([{kind: 'normal', value: 35}]);
    for (const field of ['1', '1;']) {
      await write(term, '\x1B]9;4;' + field + '\x07');
      await settle();
      expect(first.at(-1)).toEqual({kind: 'normal', value: 0});
      await write(term, '\x1B]9;4;1;35\x07');
      await settle();
      expect(first.at(-1)).toEqual({kind: 'normal', value: 35});
    }
    handle = attachProgress(term, (report) => second.push(report), undefined, handle);
    await write(term, '\x1B]9;4;2;0\x07');
    await settle();
    expect(first).toHaveLength(5);
    expect(second).toEqual([{kind: 'error'}]);
    await write(term, '\x1B]9;4;3;ignored\x07');
    await settle();
    expect(second.at(-1)).toEqual({kind: 'indeterminate'});
    await write(term, '\x1B]9;4;0;ignored\x07');
    await settle();
    expect(second).toEqual([{kind: 'error'}, {kind: 'indeterminate'}, null]);
    await write(term, '\x1B]9;4;1;80\x07');
    handle.dispose();
    await settle();
    expect(second).toHaveLength(3);
  } finally {
    if (term) {
      handle?.dispose();
      term.dispose();
    }
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
});
