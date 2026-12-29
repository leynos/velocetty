/** @file Property-check semantic clipboard policy operations and lifetime.
 * Generate reads and writes for paneClipboard in osc52.ts using fake ports.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {
  createWindowClipboardConsentLimiter,
  paneClipboard,
  type ClipboardReadReplyPorts,
  type ClipboardMode,
  type ClipboardWritePorts
} from '../../lib/utils/osc52';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const maxBytes = 65_536;
const propertyOptions = {numRuns: fastCheckRunCount(), seed: 440_052} as const;
const scalarCodePoint = fc.oneof(fc.integer({min: 0, max: 55_295}), fc.integer({min: 57_344, max: 1_114_111}));
const boundedText = fc.oneof(
  fc
    .array(scalarCodePoint, {minLength: 1, maxLength: maxBytes / 4})
    .map((codePoints) => String.fromCodePoint(...codePoints)),
  fc.constant('😀'.repeat(maxBytes / 4))
);
const timestampSequence = fc.array(fc.integer({min: -1_000_000, max: 1_000_000}), {minLength: 1, maxLength: 80});

function basicReadReplyPorts(overrides: Partial<ClipboardReadReplyPorts> = {}): ClipboardReadReplyPorts {
  return {
    isActive: () => true,
    mode: async () => 'off',
    confirmRead: async () => false,
    read: async () => 'synthetic clipboard text',
    now: () => 0,
    ...overrides
  };
}

function basicWritePorts(overrides: Partial<ClipboardWritePorts> = {}): ClipboardWritePorts {
  return {
    isActive: () => true,
    mode: async () => 'off',
    write: async () => {},
    ...overrides
  };
}

test('approved queries and writes carry arbitrary bounded Unicode as plain text', async () => {
  await fc.assert(
    fc.asyncProperty(boundedText, async (text) => {
      expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(maxBytes);
      const replies: string[] = [];
      const writes: string[] = [];
      const source = paneClipboard(
        basicReadReplyPorts({mode: async () => 'ask', confirmRead: async () => true, read: async () => text}),
        basicWritePorts(),
        createWindowClipboardConsentLimiter()
      );
      const destination = paneClipboard(
        basicReadReplyPorts(),
        basicWritePorts({
          mode: async () => 'write',
          write: async (value) => {
            writes.push(value);
          }
        }),
        createWindowClipboardConsentLimiter()
      );
      try {
        await source.replyWithApprovedClipboardText((value) => replies.push(value));
        expect(replies).toEqual([text]);
        await destination.write(replies[0] ?? '');
        expect(writes).toEqual([text]);
      } finally {
        source.dispose();
        destination.dispose();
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
      const limiter = createWindowClipboardConsentLimiter();
      const ports = basicReadReplyPorts({
        now: () => now,
        confirmRead: async () => {
          promptedAt.push(now);
          return true;
        }
      });
      const grantedAt: number[] = [];
      for (const timestamp of times) {
        now = timestamp;
        const result = await limiter(ports, new AbortController().signal);
        if (result.ok && result.value) grantedAt.push(timestamp);
      }
      expect(promptedAt).toEqual(grantedAt);
      expect(
        grantedAt.every((timestamp, index) => index === 0 || timestamp - (grantedAt[index - 1] ?? timestamp) >= 10_000)
      ).toBe(true);
    }),
    propertyOptions
  );
});

const operation = fc.constantFrom('ask', 'write', 'off', 'query', 'write-text', 'dispose');

test('arbitrary mode and disposal sequences cannot act after pane disposal', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(operation, {maxLength: 80}), async (operations) => {
      let mode: ClipboardMode = 'off';
      let disposed = false;
      const effects: Array<{kind: 'read' | 'write' | 'reply'; disposed: boolean}> = [];
      const pane = paneClipboard(
        basicReadReplyPorts({
          mode: async () => mode,
          confirmRead: async () => true,
          read: async () => {
            effects.push({kind: 'read', disposed});
            return 'synthetic clipboard text';
          }
        }),
        basicWritePorts({
          mode: async () => mode,
          write: async () => {
            effects.push({kind: 'write', disposed});
          }
        }),
        createWindowClipboardConsentLimiter()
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
          await pane.replyWithApprovedClipboardText(() => effects.push({kind: 'reply', disposed}));
        },
        'write-text': async () => {
          await pane.write('synthetic text');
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
        basicReadReplyPorts({
          mode: async () => mode,
          confirmRead: () => {
            promptStarted.resolve();
            return decision.promise;
          },
          read: async () => {
            reads.push('synthetic clipboard text');
            return 'synthetic clipboard text';
          }
        }),
        basicWritePorts({mode: async () => mode}),
        createWindowClipboardConsentLimiter()
      );
      try {
        const pending = pane.replyWithApprovedClipboardText((value) => replies.push(value));
        await promptStarted.promise;
        mode = modeAfterConsent;
        if (dispose) pane.dispose();
        decision.resolve(true);
        await pending;
        const shouldRead = modeAfterConsent === 'ask' && !dispose;
        expect(reads).toEqual(shouldRead ? ['synthetic clipboard text'] : []);
        expect(replies).toEqual(shouldRead ? ['synthetic clipboard text'] : []);
      } finally {
        pane.dispose();
      }
    }),
    propertyOptions
  );
});
