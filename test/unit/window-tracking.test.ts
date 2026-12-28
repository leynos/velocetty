/** @file Verify closed windows are cleaned and removed from the application registry. */
import {expect, test} from 'bun:test';
import {trackWindow} from '../../app/window-tracking';

test('loads a tracked window and runs cleanup before removing it on close', () => {
  const window = {id: 'tracked-window'};
  const windows = new Set<typeof window>();
  const loadedUrls: string[] = [];
  const events: string[] = [];
  let onClose: (() => void) | undefined;

  trackWindow({
    window,
    windows,
    url: 'file:///application/index.html',
    loadURL: async (url) => {
      loadedUrls.push(url);
    },
    onClose: (listener) => {
      onClose = listener;
    },
    clean: () => events.push('clean')
  });

  expect(windows.has(window)).toBe(true);
  expect(loadedUrls).toEqual(['file:///application/index.html']);
  if (!onClose) throw new Error('Expected the close handler to be registered');
  onClose();

  expect(events).toEqual(['clean']);
  expect(windows.has(window)).toBe(false);
});
