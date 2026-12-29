/**
 * @file Parse, encode, and frame bounded OSC 52 clipboard values.
 * This adapter owns UTF-8, base64, and wire-format concerns while policy
 * consumes the protocol-independent values in `osc52-types.ts`.
 */
import type {ClipboardFailure, ClipboardReply, ClipboardRequest, ClipboardResult} from './osc52-types';

export type {ClipboardFailure, ClipboardReply, ClipboardRequest, ClipboardResult} from './osc52-types';

const maxBytes = 65_536;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;

const success = <Value>(value: Value): ClipboardResult<Value> => ({ok: true, value});
const failure = (reason: ClipboardFailure): ClipboardResult<never> => ({ok: false, reason});

/** Parses the supported empty or clipboard selectors and rejects oversized input. */
export const parseRequest = (data: string): ClipboardResult<ClipboardRequest> => {
  if (data.length > maxEncoded + 2) return failure('request-too-large');

  const separator = data.indexOf(';');
  if (separator === -1) return failure('malformed-request');
  if (separator !== 0 && !data.startsWith('c;')) return failure('unsupported-selector');

  return success({payload: data.slice(separator + 1), selector: separator === 0 ? '' : 'c'});
};

/** Decodes only canonical base64 containing valid UTF-8 within the byte bound. */
export const decode = ({payload}: ClipboardRequest): ClipboardResult<string> => {
  if (!payload) return failure('empty-payload');
  if (payload.length > maxEncoded) return failure('encoded-payload-too-large');

  let binary: string;
  try {
    binary = atob(payload);
  } catch {
    return failure('invalid-base64');
  }
  if (binary.length > maxBytes) return failure('decoded-payload-too-large');
  if (btoa(binary) !== payload) return failure('non-canonical-base64');

  try {
    return success(
      new TextDecoder('utf-8', {fatal: true}).decode(
        Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0)
      )
    );
  } catch {
    return failure('invalid-utf8');
  }
};

/** Encodes text as canonical base64 only when its UTF-8 representation is bounded. */
export const encode = (text: string): ClipboardResult<string> => {
  if (text.length > maxBytes) return failure('text-too-large');

  const bytes = new TextEncoder().encode(text);
  if (bytes.length > maxBytes) return failure('text-too-large');

  let binary = '';
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return success(btoa(binary));
};

/** Frames an already validated reply for xterm's OSC 52 handler. */
export const formatReply = ({selector, payload}: ClipboardReply): string => `\x1B]52;${selector};${payload}\x1B\\`;
