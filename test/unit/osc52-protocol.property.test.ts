/** @file Property-check OSC 52 protocol conversion outside clipboard policy.
 * Send generated payloads through createOsc52ProtocolHandler in osc52-protocol.ts.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {createWindowClipboardConsentLimiter, paneClipboard} from '../../lib/utils/osc52';
import {createOsc52ProtocolHandler, encodeReply, parseRequest} from '../../lib/utils/osc52-protocol';
import type {ClipboardDiagnostic} from '../../lib/utils/osc52-protocol';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const maxBytes = 65_536;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;
const propertyOptions = {numRuns: fastCheckRunCount(), seed: 440_053} as const;
const payload = fc.oneof(
  fc.string({maxLength: 256}),
  fc.constantFrom('Zg==', 'Zg', 'Zh==', '/w==', 'wA==', '4oI='),
  fc.constant('A'.repeat(maxEncoded + 8))
);

function canonicalUtf8(candidate: string): string | undefined {
  if (!candidate || candidate.length > maxEncoded) return;
  try {
    const binary = atob(candidate);
    if (binary.length > maxBytes || btoa(binary) !== candidate) return;
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(
      Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0)
    );
  } catch {
    return;
  }
}

test('arbitrary write payloads cross the protocol boundary only as canonical bounded UTF-8', () => {
  fc.assert(
    fc.property(payload, (candidate) => {
      const operation = parseRequest(`c;${candidate}`);
      const expected = canonicalUtf8(candidate);
      expect(operation.ok && operation.value.kind === 'write' ? operation.value.text : undefined).toBe(expected);
    }),
    propertyOptions
  );
});

test('write requests accept exactly 65,536 decoded bytes and reject the next byte', () => {
  const atLimit = 'a'.repeat(maxBytes);
  const overLimit = 'a'.repeat(maxBytes + 1);
  const accepted = parseRequest(`c;${btoa(atLimit)}`);
  const rejected = parseRequest(`c;${btoa(overLimit)}`);

  expect(accepted).toEqual({ok: true, value: {kind: 'write', text: atLimit}});
  expect(rejected).toEqual({ok: false, reason: 'decoded-payload-too-large'});
});

test('write protocol failures retain their exact boundary reasons', () => {
  expect(parseRequest(`c;${'A'.repeat(maxEncoded + 1)}`)).toEqual({
    ok: false,
    reason: 'request-too-large'
  });
  expect(parseRequest(`;${'A'.repeat(maxEncoded + 1)}`)).toEqual({
    ok: false,
    reason: 'encoded-payload-too-large'
  });
  expect(parseRequest('c;/w==')).toEqual({ok: false, reason: 'invalid-utf8'});
  expect(parseRequest('c;Zh==')).toEqual({ok: false, reason: 'non-canonical-base64'});
});

test('clipboard reads reply at the byte limit and report without replying above it', async () => {
  const reports: ClipboardDiagnostic[] = [];
  const replies: string[] = [];
  let readText = `${'\u0800'.repeat(21_845)}a`;
  expect(new TextEncoder().encode(readText).byteLength).toBe(maxBytes);
  const handle = createOsc52ProtocolHandler({
    policy: {
      replyWithApprovedClipboardText: async (reply) => {
        reply(readText);
        return 'granted';
      },
      write: async () => 'granted'
    },
    report: (reason) => reports.push(reason),
    reply: (data) => replies.push(data)
  });

  await handle('c;?');
  expect(replies).toHaveLength(1);
  expect(replies[0]).toStartWith('\x1B]52;c;');
  expect(replies[0]).toEndWith('\x1B\\');
  const atLimitPayload = replies[0].slice('\x1B]52;c;'.length, -'\x1B\\'.length);
  const atLimitBytes = atob(atLimitPayload);
  expect(atLimitBytes).toHaveLength(maxBytes);
  expect(new TextDecoder().decode(Uint8Array.from(atLimitBytes, (byte) => byte.codePointAt(0) ?? 0))).toBe(readText);
  expect(reports).toEqual(['granted']);

  readText += 'a';
  expect(new TextEncoder().encode(readText).byteLength).toBe(maxBytes + 1);
  replies.length = 0;
  reports.length = 0;
  await handle('c;?');
  expect(replies).toEqual([]);
  expect(reports).toEqual(['text-too-large']);
});

const askMode = async () => 'ask' as const;

test('oversized clipboard reads report a protocol failure without sending a reply', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({min: maxBytes / 4 + 1, max: maxBytes / 4 + 64}), async (emojiCount) => {
      const reports: ClipboardDiagnostic[] = [];
      const replies: string[] = [];
      const policy = paneClipboard(
        {
          isActive: () => true,
          mode: askMode,
          now: () => 0,
          confirmRead: async () => true,
          read: async () => '😀'.repeat(emojiCount)
        },
        {
          isActive: () => true,
          mode: askMode,
          write: async () => {}
        },
        createWindowClipboardConsentLimiter()
      );
      const handle = createOsc52ProtocolHandler({
        policy,
        report: (reason) => reports.push(reason),
        reply: (data) => replies.push(data)
      });
      try {
        await handle('c;?');
        expect(replies).toEqual([]);
        expect(reports).toEqual(['text-too-large']);
      } finally {
        policy.dispose();
      }
    }),
    propertyOptions
  );
});

test('response encoding and wire framing stay together in the protocol adapter', () => {
  expect(encodeReply('c', 'synthetic text')).toEqual({
    ok: true,
    value: '\x1B]52;c;c3ludGhldGljIHRleHQ=\x1B\\'
  });
});

test('a leading byte order mark is clipboard data, including when it is the only character', () => {
  for (const text of ['\uFEFF', '\uFEFFhello', '\uFEFF\uFEFFhello']) {
    const payload = Buffer.from(text).toString('base64');
    expect(parseRequest(`c;${payload}`)).toEqual({ok: true, value: {kind: 'write', text}});
  }
});
