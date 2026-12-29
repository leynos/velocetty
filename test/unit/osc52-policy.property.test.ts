/** @file Property checks for OSC 52 encoding, consent limits, and pane lifetime. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {paneClipboard, promptLimiter, type ClipboardMode, type ClipboardPorts} from '../../lib/utils/osc52';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const maxBytes = 65_536;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;
const propertyOptions = {numRuns: fastCheckRunCount(), seed: 440_052} as const;
const scalarCodePoint = fc.oneof(fc.integer({min: 0, max: 55_295}), fc.integer({min: 57_344, max: 1_114_111}));
const boundedText = fc.oneof(
  fc
    .array(scalarCodePoint, {minLength: 1, maxLength: maxBytes / 4})
    .map((codePoints) => String.fromCodePoint(...codePoints)),
  fc.constant('😀'.repeat(maxBytes / 4))
);
const payload = fc.oneof(
  fc.string({maxLength: 256}),
  fc.constantFrom('Zg==', 'Zg', 'Zh==', '/w==', 'wA==', '4oI='),
  fc.constant('A'.repeat(maxEncoded + 8))
);
const timestampSequence = fc.array(fc.integer({min: -1_000_000, max: 1_000_000}), {minLength: 1, maxLength: 80});

function canonicalUtf8(payload: string): string | undefined {
  if (!payload || payload.length > maxEncoded) return;
  try {
    const binary = atob(payload);
    if (binary.length > maxBytes || btoa(binary) !== payload) return;
    return new TextDecoder('utf-8', {fatal: true}).decode(
      Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0)
    );
  } catch {
    return;
  }
}

function basicPorts(overrides: Partial<ClipboardPorts> = {}): ClipboardPorts {
  return {
    mode: async () => 'off',
    confirmRead: async () => false,
    read: async () => 'synthetic clipboard text',
    write: async () => {},
    reply: () => {},
    now: () => 0,
    ...overrides
  };
}

function responsePayload(response: string): string {
  const prefix = '\x1B]52;c;';
  const suffix = '\x1B\\';
  if (!response.startsWith(prefix) || !response.endsWith(suffix)) {
    throw new Error('Expected one synthetic OSC 52 clipboard response.');
  }
  return response.slice(prefix.length, -suffix.length);
}

test('encoding and decoding round-trip arbitrary bounded Unicode through the policy ports', async () => {
  await fc.assert(
    fc.asyncProperty(boundedText, async (text) => {
      expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(maxBytes);
      const replies: string[] = [];
      const writes: string[] = [];
      const source = paneClipboard(
        basicPorts({
          mode: async () => 'ask',
          confirmRead: async () => true,
          read: async () => text,
          reply: (value) => replies.push(value)
        }),
        promptLimiter()
      );
      const destination = paneClipboard(
        basicPorts({
          mode: async () => 'write',
          write: async (value) => {
            writes.push(value);
          }
        }),
        promptLimiter()
      );
      try {
        await source.handle('c;?');
        expect(replies).toHaveLength(1);
        await destination.handle(`c;${responsePayload(replies[0] ?? '')}`);
        expect(writes).toEqual([text]);
      } finally {
        source.dispose();
        destination.dispose();
      }
    }),
    propertyOptions
  );
});

test('arbitrary payloads are written only when they are canonical bounded UTF-8 base64', async () => {
  await fc.assert(
    fc.asyncProperty(payload, async (candidate) => {
      const writes: string[] = [];
      const pane = paneClipboard(
        basicPorts({
          mode: async () => 'write',
          write: async (value) => {
            writes.push(value);
          }
        }),
        promptLimiter()
      );
      try {
        await pane.handle(`c;${candidate}`);
        const expected = canonicalUtf8(candidate);
        expect(writes).toEqual(expected === undefined ? [] : [expected]);
      } finally {
        pane.dispose();
      }
    }),
    propertyOptions
  );
});

test('oversized synthetic read results never produce OSC 52 replies', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({min: maxBytes / 4 + 1, max: maxBytes / 4 + 64}), async (emojiCount) => {
      const replies: string[] = [];
      const pane = paneClipboard(
        basicPorts({
          mode: async () => 'ask',
          confirmRead: async () => true,
          read: async () => '😀'.repeat(emojiCount),
          reply: (value) => replies.push(value)
        }),
        promptLimiter()
      );
      try {
        await pane.handle('c;?');
        expect(replies).toEqual([]);
      } finally {
        pane.dispose();
      }
    }),
    propertyOptions
  );
});

test('arbitrary timestamp sequences never grant prompts within ten seconds of each other', async () => {
  await fc.assert(
    fc.asyncProperty(timestampSequence, async (times) => {
      let now = 0;
      const promptedAt: number[] = [];
      const limiter = promptLimiter();
      const ports = basicPorts({
        now: () => now,
        confirmRead: async () => {
          promptedAt.push(now);
          return true;
        }
      });
      const grantedAt: number[] = [];
      for (const timestamp of times) {
        now = timestamp;
        if (await limiter(ports, new AbortController().signal)) grantedAt.push(timestamp);
      }
      expect(promptedAt).toEqual(grantedAt);
      expect(
        grantedAt.every((timestamp, index) => index === 0 || timestamp - (grantedAt[index - 1] ?? timestamp) >= 10_000)
      ).toBe(true);
    }),
    propertyOptions
  );
});

const operation = fc.constantFrom('ask', 'write', 'off', 'query', 'write-payload', 'dispose');

test('arbitrary sequential mode and disposal commands cannot act after pane disposal', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(operation, {maxLength: 80}), async (operations) => {
      let mode: ClipboardMode = 'off';
      let disposed = false;
      const effects: Array<{kind: 'read' | 'write' | 'reply'; disposed: boolean}> = [];
      const pane = paneClipboard(
        basicPorts({
          mode: async () => mode,
          confirmRead: async () => true,
          read: async () => {
            effects.push({kind: 'read', disposed});
            return 'synthetic clipboard text';
          },
          write: async () => {
            effects.push({kind: 'write', disposed});
          },
          reply: () => {
            effects.push({kind: 'reply', disposed});
          }
        }),
        promptLimiter()
      );
      const commands = {
        ask: async () => {
          mode = 'ask';
        },
        write: async () => {
          mode = 'write';
        },
        off: async () => {
          mode = 'off';
        },
        query: async () => {
          await pane.handle('c;?');
        },
        'write-payload': async () => {
          await pane.handle('c;Zg==');
        },
        dispose: async () => {
          pane.dispose();
          disposed = true;
        }
      };
      try {
        for (const current of operations) {
          await commands[current]();
          await Promise.resolve();
        }
        expect(effects.some((effect) => effect.disposed)).toBe(false);
      } finally {
        pane.dispose();
      }
    }),
    propertyOptions
  );
});

test('an approved query rechecks live mode and pane lifetime before reading or replying', async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom('off', 'write', 'ask'), fc.boolean(), async (modeAfterConsent, dispose) => {
      const promptStarted = Promise.withResolvers<void>();
      const decision = Promise.withResolvers<boolean>();
      let mode: ClipboardMode = 'ask';
      const reads: string[] = [];
      const replies: string[] = [];
      const pane = paneClipboard(
        basicPorts({
          mode: async () => mode,
          confirmRead: () => {
            promptStarted.resolve();
            return decision.promise;
          },
          read: async () => {
            reads.push('synthetic clipboard text');
            return 'synthetic clipboard text';
          },
          reply: (value) => replies.push(value)
        }),
        promptLimiter()
      );
      try {
        const pending = pane.handle('c;?');
        await promptStarted.promise;
        mode = modeAfterConsent;
        if (dispose) pane.dispose();
        decision.resolve(true);
        await pending;
        const shouldRead = modeAfterConsent === 'ask' && !dispose;
        expect(reads).toEqual(shouldRead ? ['synthetic clipboard text'] : []);
        expect(replies).toHaveLength(shouldRead ? 1 : 0);
      } finally {
        pane.dispose();
      }
    }),
    propertyOptions
  );
});
