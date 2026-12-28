/**
 * @file Check the renderer contract in shared/src/types/clipboard.ts.
 *
 * Compile-time cases guard the session ID brand and nullable text reply used
 * by the clipboard.readFileArguments IPC handler in app/clipboard.ts.
 */
import {expect, test} from 'bun:test';
import type {ClipboardIpcCommands} from '@shared/types/clipboard';
import type {SessionId} from '@shared/types/common';

type ReadArguments = ClipboardIpcCommands['clipboard.readFileArguments'];
function assertTypeContracts(read: ReadArguments, id: SessionId) {
  const reply: string | null = read(id);
  // @ts-expect-error A raw string is not a session identifier.
  read('raw');
  // @ts-expect-error Numeric replies cannot carry paste text.
  const numberReply: ReturnType<ReadArguments> = 4;
  return {reply, numberReply};
}
test('type contracts are checked without accessing the clipboard', () => {
  expect(assertTypeContracts).toBeFunction();
});
