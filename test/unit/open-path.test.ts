/** @file Check directory and file routing without a live shell. */
import {expect, test} from 'bun:test';
import {openPath} from '../../lib/actions/open-path';
import {droppedInput} from '../../app/utils/dropped-url';

function capture(path: string, directory: boolean) {
  const calls: Array<string | undefined> = [];
  openPath(path, directory, {start: (cwd) => calls.push(cwd), queueFile: (file) => calls.push('file ' + file)});
  return calls;
}

test('directories start exactly one session and never queue terminal input', () => {
  for (const path of ["/tmp/it's a directory", '/tmp/"quotes"', '/tmp/line\nbreak']) {
    expect(capture(path, true)).toEqual([path]);
  }
});

test('controls in file names never reach either insertion route', () => {
  for (const character of ['\n', '\r', '\t', '\u001B', '\u007F', '\u009B', '\u2028']) {
    const file = 'one' + character + 'two';
    expect(capture(file, false)).toEqual([]);
    expect(droppedInput('file:///C:/' + encodeURIComponent(file))).toBeUndefined();
  }
  expect(capture('one two', false)).toEqual(['file one two', undefined]);
});
