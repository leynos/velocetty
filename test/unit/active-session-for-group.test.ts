/** @file Check tab activation without enumerating sessions in unrelated tabs. */
import {expect, test} from 'bun:test';
import {activeSessionForGroup} from '../../lib/utils/term-groups';

test('only the requested own session can be activated', () => {
  const sessions = new Proxy(
    {current: 'active'},
    {
      ownKeys() {
        throw new Error('Unexpected scan of all tabs');
      }
    }
  );
  expect(activeSessionForGroup(sessions, 'current')).toBe('active');
  expect(activeSessionForGroup(sessions, 'closed')).toBeUndefined();
  expect(activeSessionForGroup(sessions, 'constructor')).toBeUndefined();
});
