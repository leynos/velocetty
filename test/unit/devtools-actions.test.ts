/** @file Check the DevTools action filter with split synthetic clipboard output. */
import {expect, test} from 'bun:test';
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import {includeDevToolsAction} from '../../lib/store/devtools-actions';

test('no part of a remote write enters either output action history', () => {
  const output = 'ordinary text\x1B]52;c;Zml4dHVyZQ==\x07';
  for (let boundary = 1; boundary < output.length; boundary++) {
    const fragments = [output.slice(0, boundary), output.slice(boundary)];
    const actions = fragments.flatMap((data) => [SESSION_ADD_DATA, SESSION_PTY_DATA].map((type) => ({type, data})));
    expect(actions.filter((action) => includeDevToolsAction({}, action))).toEqual([]);
    expect(actions.flatMap((action) => (action.type === SESSION_PTY_DATA ? [action.data] : [])).join('')).toBe(output);
  }
  expect(includeDevToolsAction({}, {type: 'SESSION_RESIZE'})).toBe(true);
});
