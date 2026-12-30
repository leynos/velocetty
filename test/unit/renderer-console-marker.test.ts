/** @file Pins the renderer error marker contract across Electron console levels. */
import {expect, test} from 'bun:test';

import {rendererConsoleErrorMarker} from '../../app/config/renderer-console-marker';
import {criticalRendererErrors} from '../e2e/renderer-error-detection';

test('formats an error from the structured console event', () => {
  expect(rendererConsoleErrorMarker({level: 'error', message: 'boom', lineNumber: 42, sourceId: 'app.js'})).toBe(
    '[e2e][renderer-error] app.js:42 boom'
  );
});

test('keeps multiline diagnostics in one marker', () => {
  const event = {
    level: 'error',
    sourceId: 'a\rb',
    lineNumber: 2,
    message: 'first\r\nsecond\nthird\u2028fourth'
  } as const;
  expect(rendererConsoleErrorMarker(event)).toBe('[e2e][renderer-error] a b:2 first second third fourth');
});

for (const level of ['info', 'warning', 'debug'] as const) {
  test(`ignores ${level} messages`, () => {
    expect(rendererConsoleErrorMarker({level, message: 'noise', lineNumber: 7, sourceId: 'app.js'})).toBeNull();
  });
}

// Pin the listener contract even on Electron versions that still emit positional arguments.
type ConsoleDetails = Parameters<typeof rendererConsoleErrorMarker>[0];
// @ts-expect-error Electron's structured event cannot have a numeric severity.
const numericSeverity: ConsoleDetails = {level: 3, message: 'boom', lineNumber: 42, sourceId: 'app.js'};
void numericSeverity;

type ListenerWindow = ConstructorParameters<typeof import('../../app/rpc').Server>[0];

type LegacyConsoleArgs = [event: Electron.Event, level: number, message: string, line: number, source: string];
declare const positionalListener: (...args: LegacyConsoleArgs) => void;

// The installed Electron version still declares deprecated positional parameters.
// Check our RPC port directly so a future widening of that port fails this test.
function checkConsoleContract(window: ListenerWindow) {
  // @ts-expect-error A line number is required for the spawn marker.
  rendererConsoleErrorMarker({level: 'error', message: 'boom', sourceId: 'app.js'});
  // @ts-expect-error A source identifier is required for the spawn marker.
  rendererConsoleErrorMarker({level: 'error', message: 'boom', lineNumber: 42});
  // @ts-expect-error The RPC listener consumes a single structured event.
  window.webContents.on('console-message', positionalListener);
}
void checkConsoleContract;

const marker = (message: string) =>
  rendererConsoleErrorMarker({level: 'error', sourceId: 'app.js', lineNumber: 7, message}) ?? '';

for (const notice of ['DevTools failed to load source map', 'Download the React DevTools']) {
  test(`only suppresses a standalone notice for ${notice}`, () => {
    expect(criticalRendererErrors(marker(notice))).toEqual([]);
    for (const message of [`Fatal initialization error\n${notice}`, `${notice}\nFatal initialization error`]) {
      expect(criticalRendererErrors(marker(message))).toEqual([message.replace('\n', ' ')]);
    }
  });
}
