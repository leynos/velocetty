/** @file Property-check OSC 52 protocol conversion outside clipboard policy. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {createWindowClipboardConsentLimiter, paneClipboard} from '../../lib/utils/osc52';
import {
  createOsc52ProtocolHandler,
  encodeReply,
  parseRequest,
  type ClipboardProtocolFailure
} from '../../lib/utils/osc52-protocol';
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
    return new TextDecoder('utf-8', {fatal: true}).decode(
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

test('oversized clipboard reads report a protocol failure without sending a reply', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({min: maxBytes / 4 + 1, max: maxBytes / 4 + 64}), async (emojiCount) => {
      const reports: ClipboardProtocolFailure[] = [];
      const replies: string[] = [];
      const policy = paneClipboard(
        {
          mode: async () => 'ask',
          now: () => 0,
          confirmRead: async () => true,
          read: async () => '😀'.repeat(emojiCount),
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
