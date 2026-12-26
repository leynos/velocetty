/** @file Binary frames for the local demonstrator. Each socket owns one session. */
import type {HostEvent, TerminalRequest, TerminalSize} from '../../../lib/transport/index';

const version = 1;
const codes = {open: 1, input: 2, resize: 3, credit: 4, close: 5, data: 6, exit: 7};
export const maxPayload = 16_384;
export const initialCredit = 65_536;

function sessionByte(session: string) {
  if (session === 'A') return 65;
  if (session === 'B') return 66;
  throw new Error('Unknown session');
}

function sizeBody({cols, rows}: TerminalSize) {
  const bytes = new Uint8Array(4);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, cols);
  view.setUint16(2, rows);
  return bytes;
}
function numberBody(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}
function body(message: TerminalRequest | HostEvent) {
  switch (message.type) {
    case 'open':
    case 'resize': {
      return sizeBody(message.size);
    }
    case 'input':
    case 'data': {
      return message.bytes;
    }
    case 'credit': {
      return numberBody(message.bytes);
    }
    case 'exit': {
      return numberBody(message.code);
    }
    case 'close': {
      return new Uint8Array();
    }
  }
}
/** Example: close for A becomes version 1, type 5, ASCII A. */
export function encode(message: TerminalRequest | HostEvent) {
  const payload = body(message);
  if (payload.length > maxPayload) throw new Error('Oversized frame');
  const packet = new Uint8Array(3 + payload.length);
  packet.set([version, codes[message.type], sessionByte(message.session)]);
  packet.set(payload, 3);
  return packet;
}
function dimensions(view: DataView) {
  const cols = view.getUint16(0);
  const rows = view.getUint16(2);
  if (cols < 1 || cols > 500) throw new Error('Column range');
  if (rows < 1 || rows > 250) throw new Error('Row range');
  return {cols, rows};
}
/** Example: decode rejects a B frame arriving on A's socket before dispatch. */
export function decode(session: string, packet: Uint8Array): TerminalRequest | HostEvent {
  validateSession(session, packet);
  return decodeBody(session, packet);
}
function validateSession(session: string, packet: Uint8Array) {
  if (packet[0] !== version || packet[2] !== sessionByte(session)) throw new Error('Protocol mismatch');
}
function decodeBody(session: string, packet: Uint8Array): TerminalRequest | HostEvent {
  const code = packet[1];
  const bytes = packet.subarray(3);
  if (code === codes.close && bytes.length === 0) return {type: 'close', session};
  if (code === codes.input || code === codes.data) {
    checkLength(bytes.length);
    return {type: code === codes.input ? 'input' : 'data', session, bytes};
  }
  return control(code, session, bytes);
}
function control(code: number, session: string, bytes: Uint8Array): TerminalRequest | HostEvent {
  if (bytes.length !== 4) throw new Error('Invalid control');
  const view = new DataView(bytes.buffer, bytes.byteOffset, 4);
  switch (code) {
    case codes.open: {
      return {type: 'open', session, size: dimensions(view)};
    }
    case codes.resize: {
      return {type: 'resize', session, size: dimensions(view)};
    }
    case codes.credit: {
      return {type: 'credit', session, bytes: view.getUint32(0)};
    }
    case codes.exit: {
      return {type: 'exit', session, code: view.getUint32(0)};
    }
    default: {
      throw new Error('Unexpected control');
    }
  }
}

function checkLength(length: number) {
  if (length === 0 || length > maxPayload) throw new Error('Payload size');
}
