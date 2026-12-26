/** @file Exercises token attribution and partial request boundaries without Electron. */
import {expect, test} from 'bun:test';
import {readRequests} from '../../app/config/e2e-shortcut-requests';

test('a later snapshot resumes at the incomplete request and preserves its token', () => {
  const partial = 'ctrl+n\n \n#2\tctrl+';
  const first = readRequests(partial, 0);
  expect(first.requests).toEqual([{replyPrefix: '', shortcut: 'ctrl+n'}]);
  expect(readRequests(partial, first.offset)).toEqual({offset: first.offset, requests: []});
  const complete = `${partial}b\n#3\tctrl+c\n`;
  expect(readRequests(complete, first.offset)).toEqual({
    offset: complete.length,
    requests: [
      {replyPrefix: '#2 ', shortcut: 'ctrl+b'},
      {replyPrefix: '#3 ', shortcut: 'ctrl+c'}
    ]
  });
});
