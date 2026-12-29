/** @file Compile-time contracts for the browser terminal host port. */
import {expect, test} from 'bun:test';

import type {HostEvent, TerminalRequest, TerminalSize} from '../../lib/transport';

/** Statements the runtime never executes; `make typecheck` compiles them. */
const assertTypeContracts = (): void => {
  const size: TerminalSize = {cols: 80, rows: 24};
  const requests: readonly TerminalRequest[] = [
    {type: 'open', session: 'A', size},
    {type: 'input', session: 'A', bytes: new Uint8Array([65])},
    {type: 'resize', session: 'A', size},
    {type: 'credit', session: 'A', bytes: 1},
    {type: 'close', session: 'A'}
  ];
  const events: readonly HostEvent[] = [
    {type: 'data', session: 'A', bytes: new Uint8Array([65])},
    {type: 'exit', session: 'A', code: 0}
  ];
  void requests;
  void events;

  // @ts-expect-error opening a session requires its initial size
  const openWithoutSize: TerminalRequest = {type: 'open', session: 'A'};
  void openWithoutSize;
  // @ts-expect-error resizing a session requires its next size
  const resizeWithoutSize: TerminalRequest = {type: 'resize', session: 'A'};
  void resizeWithoutSize;
  // @ts-expect-error terminal input is a byte array, not a string
  const inputWithText: TerminalRequest = {type: 'input', session: 'A', bytes: 'text'};
  void inputWithText;
  // @ts-expect-error returned credit is a byte count, not a byte array
  const creditWithBytes: TerminalRequest = {type: 'credit', session: 'A', bytes: new Uint8Array([65])};
  void creditWithBytes;
  // @ts-expect-error close releases a session and does not carry dimensions
  const closeWithSize: TerminalRequest = {type: 'close', session: 'A', size};
  void closeWithSize;
  // @ts-expect-error exit events always carry the host process code
  const exitWithoutCode: HostEvent = {type: 'exit', session: 'A'};
  void exitWithoutCode;
  // @ts-expect-error every request names the session it addresses
  const requestWithoutSession: TerminalRequest = {type: 'close'};
  void requestWithoutSession;
  // @ts-expect-error every event names the session it describes
  const eventWithoutSession: HostEvent = {type: 'exit', code: 0};
  void eventWithoutSession;
};

test('browser terminal host request and event contracts compile', () => {
  expect(assertTypeContracts).toBeFunction();
});
