/** @file Translate xterm input events into non-empty UTF-8 messages for either host. */
import type {BrowserTerminalHost} from '../../lib/transport';

const encoder = new TextEncoder();

/** Example: an empty composition commit sends nothing, while two 'x' events send two bytes. */
export function forwardInput(port: BrowserTerminalHost, session: string, text: string) {
  // Servo can finish composition without producing text. The wire protocol
  // cannot acknowledge zero bytes and consecutive real inputs are significant.
  if (text.length === 0) return;
  port.send({type: 'input', session, bytes: encoder.encode(text)});
}
