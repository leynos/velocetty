/** @file Verify closed windows are cleaned and removed from the application registry.
 * The suite exercises window-tracking.
 */
import {expect, test} from 'bun:test';
import {trackBrowserWindow} from '../../app/window-tracking';

test('loads a tracked window and runs cleanup before removing it on close', () => {
  const events: string[] = [];
  let onClose: (() => void) | undefined;
  const window = {
    loadURL: async (url: string) => {
      expect(windows.has(window)).toBe(true);
      events.push(url);
    },
    on: (event: 'close', listener: () => void) => {
      expect(event).toBe('close');
      onClose = listener;
    },
    clean: () => {
      expect(windows.has(window)).toBe(true);
      events.push('clean');
    }
  };
  const windows = new Set<typeof window>();
  trackBrowserWindow(window, windows, 'file:///application/index.html');
  expect(events).toEqual(['file:///application/index.html']);
  if (!onClose) throw new Error('Expected the close handler to be registered');
  onClose();
  expect(events).toEqual(['file:///application/index.html', 'clean']);
  expect(windows.has(window)).toBe(false);
});
