/** @file Pins the renderer error marker contract across Electron console levels. */
import {expect, test} from 'bun:test';

import {rendererConsoleErrorMarker} from '../../app/config/renderer-console-marker';

test('formats an error from the structured console event', () => {
  expect(rendererConsoleErrorMarker({level: 'error', message: 'boom', lineNumber: 42, sourceId: 'app.js'})).toBe(
    '[e2e][renderer-error] app.js:42 boom'
  );
});

for (const level of ['info', 'warning', 'debug'] as const) {
  test(`ignores ${level} messages`, () => {
    expect(rendererConsoleErrorMarker({level, message: 'noise', lineNumber: 7, sourceId: 'app.js'})).toBeNull();
  });
}
