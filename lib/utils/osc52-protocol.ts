/** @file Translate OSC 52 wire requests into domain clipboard operations.
 * createOsc52ProtocolHandler decodes requests for ClipboardPolicyPort from
 * osc52-types.ts and frames replies for term-clipboard-handler.ts.
 */
import type {ClipboardPolicyOutcome, ClipboardPolicyPort} from './osc52-types';

/** A protocol-specific rejection that never includes request contents. */
export type ClipboardProtocolFailure =
  | 'malformed-request'
  | 'unsupported-selector'
  | 'request-too-large'
  | 'empty-payload'
  | 'encoded-payload-too-large'
  | 'invalid-base64'
  | 'non-canonical-base64'
  | 'decoded-payload-too-large'
  | 'invalid-utf8'
  | 'text-too-large';

/** Final outcome after the protocol adapter has handled reply encoding. */
export type ClipboardDiagnostic = ClipboardPolicyOutcome | ClipboardProtocolFailure;

/** A successful protocol value or one protocol-specific rejection. */
export type ClipboardProtocolResult<Value> =
  | Readonly<{ok: true; value: Value}>
  | Readonly<{ok: false; reason: ClipboardProtocolFailure}>;

/** Parsed protocol requests before they cross into clipboard policy. */
export type ClipboardProtocolOperation =
  | Readonly<{kind: 'query'; selector: '' | 'c'}>
  | Readonly<{kind: 'write'; text: string}>;

/** Ports needed to adapt OSC 52 input and replies around domain policy. */
export type Osc52ProtocolHandlerPorts = Readonly<{
  policy: ClipboardPolicyPort;
  report: (reason: ClipboardDiagnostic) => void;
  reply: (data: string) => void;
}>;

const maxBytes = 65_536;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;

const success = <Value>(value: Value): ClipboardProtocolResult<Value> => ({ok: true, value});
const failure = (reason: ClipboardProtocolFailure): ClipboardProtocolResult<never> => ({ok: false, reason});

/** Decodes canonical base64 containing valid UTF-8 within the byte bound. */
export const decode = (payload: string): ClipboardProtocolResult<string> => {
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
      new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(
        Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0)
      )
    );
  } catch {
    return failure('invalid-utf8');
  }
};

/** Encodes bounded clipboard text for an OSC 52 response. */
export const encode = (text: string): ClipboardProtocolResult<string> => {
  if (text.length > maxBytes) return failure('text-too-large');

  const bytes = new TextEncoder().encode(text);
  if (bytes.length > maxBytes) return failure('text-too-large');

  let binary = '';
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return success(btoa(binary));
};

/** Parses OSC 52 and converts writes into plain text before policy sees them. */
export const parseRequest = (data: string): ClipboardProtocolResult<ClipboardProtocolOperation> => {
  if (data.length > maxEncoded + 2) return failure('request-too-large');

  const separator = data.indexOf(';');
  if (separator === -1) return failure('malformed-request');
  if (separator !== 0 && !data.startsWith('c;')) return failure('unsupported-selector');

  const selector = separator === 0 ? '' : 'c';
  const payload = data.slice(separator + 1);
  if (payload === '?') return success({kind: 'query', selector});

  const decoded = decode(payload);
  return decoded.ok ? success({kind: 'write', text: decoded.value}) : decoded;
};

/** Frames bounded text as OSC 52 at the protocol boundary. */
export const encodeReply = (selector: '' | 'c', text: string): ClipboardProtocolResult<string> => {
  const encoded = encode(text);
  if (!encoded.ok) return encoded;
  return success(`\x1B]52;${selector};${encoded.value}\x1B\\`);
};

/** Creates the xterm handler that keeps selectors and protocol errors in this adapter. */
export function createOsc52ProtocolHandler({policy, report, reply}: Osc52ProtocolHandlerPorts) {
  return async (data: string): Promise<boolean> => {
    const operation = parseRequest(data);
    if (!operation.ok) {
      report(operation.reason);
      return true;
    }

    if (operation.value.kind === 'write') {
      report(await policy.write(operation.value.text));
      return true;
    }

    const {selector} = operation.value;
    let replyFailure: ClipboardProtocolFailure | undefined;
    const outcome = await policy.replyWithApprovedClipboardText((text) => {
      const response = encodeReply(selector, text);
      if (!response.ok) {
        replyFailure = response.reason;
        return;
      }
      reply(response.value);
    });
    report(replyFailure ?? outcome);
    return true;
  };
}
