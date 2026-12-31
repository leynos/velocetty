/** @file Formats error-level renderer console events for the E2E marker stream. */

type ConsoleMessage = Pick<
  Electron.WebContentsConsoleMessageEventParams,
  'level' | 'message' | 'lineNumber' | 'sourceId'
>;

/**
 * Returns the marker for a renderer error, if the message has error severity.
 *
 * @example
 * ```ts
 * rendererConsoleErrorMarker({level: 'error', message: 'boom', lineNumber: 7, sourceId: 'app.js'});
 * // '[e2e][renderer-error] app.js:7 boom'
 * ```
 */
export const rendererConsoleErrorMarker = ({level, message, lineNumber, sourceId}: ConsoleMessage): string | null =>
  level === 'error'
    ? `[e2e][renderer-error] ${sourceId}:${lineNumber} ${message}`.replaceAll(/\r\n|[\r\n\u2028\u2029]/gu, ' ')
    : null;
