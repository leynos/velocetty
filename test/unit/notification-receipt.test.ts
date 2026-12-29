/** @file Check the main-process notification boundary before renderer delivery.
 * The suite exercises notifications.
 */
import {expect, spyOn, test} from 'bun:test';
import {receiveNotification} from '../../app/notifications';

test('receipt preserves message text and warns only for a supplied unusable link', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const url of [undefined, null, '', 'https://example.org/', 'ssh://example.org']) {
      const delivered: unknown[] = [];
      receiveNotification({text: 'News', url}, (message) => delivered.push(message));
      expect(delivered).toEqual([{text: 'News', url: url === 'https://example.org/' ? url : null, dismissable: true}]);
    }
    expect(warn.mock.calls).toEqual([['[notification]', {category: 'invalid-web-link'}]]);
  } finally {
    warn.mockRestore();
  }
});
