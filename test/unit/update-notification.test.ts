/** @file Preserve the exact mapped values seen by mapNotificationsState plug-ins. */
import {expect, test} from 'bun:test';
import {mapUpdateNotification} from '../../lib/containers/update-notification';

test('shown updates preserve the own note key and distinguish missing and empty notes', () => {
  const ui = {updateVersion: '4.0', updateReleaseUrl: null, updateCanInstall: true};
  for (const [updateNotes, updateNote] of [
    [null, undefined],
    ['', ''],
    ['first\nsecond', 'first']
  ] as const) {
    expect(mapUpdateNotification({...ui, updateNotes})).toStrictEqual({...ui, updateShowing: true, updateNote});
  }
});
