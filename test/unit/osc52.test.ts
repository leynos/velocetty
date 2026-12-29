/** @file Exercise clipboard policy through semantic read and write operations. */
import {expect, test} from 'bun:test';
import {
  paneClipboard,
  createWindowClipboardConsentLimiter,
  type ClipboardDiagnostic,
  type ClipboardMode
} from '../../lib/utils/osc52';

const askMode = async () => 'ask' as const;

function fixture(
  mode: ClipboardMode = 'off',
  confirm = async (_signal: AbortSignal) => true,
  limit = createWindowClipboardConsentLimiter()
) {
  const replies: string[] = [];
  const writes: string[] = [];
  const diagnostics: ClipboardDiagnostic[] = [];
  let reads = 0;
  let now = 0;
  const readMode = async () => mode;
  const report = (reason: ClipboardDiagnostic) => diagnostics.push(reason);
  const pane = paneClipboard(
    {
      mode: readMode,
      now: () => now,
      confirmRead: confirm,
      report,
      read: async () => {
        reads++;
        return 'synthetic text';
      }
    },
    {
      mode: readMode,
      report,
      write: async (text) => {
        writes.push(text);
      }
    },
    limit
  );
  return {
    ...pane,
    diagnostics,
    replies,
    writes,
    reads: () => reads,
    replyWithApprovedClipboardText: () => pane.replyWithApprovedClipboardText((text) => replies.push(text)),
    advance: () => {
      now += 10_000;
    }
  };
}

test('disabled and write-only terminals never return clipboard data', async () => {
  for (const mode of ['off', 'write'] as const) {
    const pane = fixture(mode);
    await pane.write('synthetic write');
    await pane.replyWithApprovedClipboardText();
    expect(pane.writes).toEqual(mode === 'write' ? ['synthetic write'] : []);
    expect(pane.reads()).toBe(0);
    expect(pane.replies).toEqual([]);
  }
});

test('an approved query returns plain text only through its supplied reply port', async () => {
  const pane = fixture('ask');
  await pane.replyWithApprovedClipboardText();
  expect(pane.replies).toEqual(['synthetic text']);
  expect(pane.diagnostics).toContain('granted');
});

test('only the requesting pane receives an approved reply and prompts are rate limited', async () => {
  const limiter = createWindowClipboardConsentLimiter();
  const first = fixture('ask', async () => true, limiter);
  let prompts = 0;
  const second = fixture(
    'ask',
    async () => {
      prompts++;
      return false;
    },
    limiter
  );
  await Promise.all([first.replyWithApprovedClipboardText(), second.replyWithApprovedClipboardText()]);
  expect(first.replies).toEqual(['synthetic text']);
  expect(prompts).toBe(0);
  expect(second.replies).toEqual([]);
  expect(second.diagnostics).toContain('prompt-rate-limited');
  second.advance();
  await second.replyWithApprovedClipboardText();
  expect(prompts).toBe(1);
  expect(second.replies).toEqual([]);
  expect(second.reads()).toBe(0);
});

test('pane disposal cancels pending consent before reading', async () => {
  const started = Promise.withResolvers<void>();
  const pane = fixture(
    'ask',
    (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(true));
        started.resolve();
      })
  );
  const pending = pane.replyWithApprovedClipboardText();
  await started.promise;
  pane.dispose();
  await pending;
  expect(pane.reads()).toBe(0);
  expect(pane.replies).toEqual([]);
});

test('the cooldown starts after consent closes, including slow decisions', async () => {
  const started = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<boolean>();
  let prompts = 0;
  const pane = fixture('ask', () => {
    prompts++;
    started.resolve();
    return decision.promise;
  });
  const pending = pane.replyWithApprovedClipboardText();
  await started.promise;
  pane.advance();
  decision.resolve(false);
  await pending;
  await pane.replyWithApprovedClipboardText();
  expect(prompts).toBe(1);
  pane.advance();
  await pane.replyWithApprovedClipboardText();
  expect(prompts).toBe(2);
});

for (const action of ['revoke', 'dispose'] as const) {
  test(`${action} during a pending read suppresses its reply`, async () => {
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<string>();
    let mode: ClipboardMode = 'ask';
    const replies: string[] = [];
    const readMode = async () => mode;
    const pane = paneClipboard(
      {
        mode: readMode,
        now: () => 0,
        confirmRead: async () => true,
        read: () => {
          started.resolve();
          return result.promise;
        }
      },
      {
        mode: readMode,
        write: async () => {}
      },
      createWindowClipboardConsentLimiter()
    );
    const pending = pane.replyWithApprovedClipboardText((text) => replies.push(text));
    await started.promise;
    if (action === 'dispose') pane.dispose();
    else mode = 'off';
    result.resolve('synthetic fixture');
    await pending;
    expect(replies).toEqual([]);
  });
}

test('inactive queries do not consume the window budget and failures contain no clipboard text', async () => {
  const diagnostics: ClipboardDiagnostic[] = [];
  let active = false;
  let prompts = 0;
  let replies = 0;
  const report = (reason: ClipboardDiagnostic) => diagnostics.push(reason);
  const pane = paneClipboard(
    {
      mode: askMode,
      isActive: () => active,
      now: () => 0,
      report,
      confirmRead: async () => {
        prompts++;
        return true;
      },
      read: async () => {
        throw new Error('private synthetic text');
      }
    },
    {
      mode: askMode,
      isActive: () => active,
      report,
      write: async () => {}
    },
    createWindowClipboardConsentLimiter()
  );
  await pane.replyWithApprovedClipboardText(() => {
    replies++;
  });
  expect(prompts).toBe(0);
  active = true;
  await pane.replyWithApprovedClipboardText(() => {
    replies++;
  });
  expect(prompts).toBe(1);
  expect(diagnostics).toEqual(['pane-inactive', 'granted', 'port-failure']);
  expect(replies).toBe(0);
});

for (const action of ['dispose', 'deactivate'] as const) {
  for (const operation of ['read', 'reply', 'write'] as const) {
    test(`${action} while checking mode before ${operation} cancels that operation`, async () => {
      const started = Promise.withResolvers<void>();
      const pendingMode = Promise.withResolvers<ClipboardMode>();
      const lookup = {read: 2, reply: 3, write: 1}[operation];
      const effects: string[] = [];
      let active = true;
      let calls = 0;
      const readMode = async () => {
        if (++calls !== lookup) return 'ask' as const;
        started.resolve();
        return pendingMode.promise;
      };
      const pane = paneClipboard(
        {
          mode: readMode,
          now: () => 0,
          isActive: () => active,
          confirmRead: async () => true,
          read: async () => {
            effects.push('read');
            return 'synthetic';
          }
        },
        {
          mode: readMode,
          isActive: () => active,
          write: async () => void effects.push('write')
        },
        createWindowClipboardConsentLimiter()
      );
      const task =
        operation === 'write'
          ? pane.write('synthetic')
          : pane.replyWithApprovedClipboardText(() => effects.push('reply'));
      await started.promise;
      if (action === 'dispose') pane.dispose();
      else active = false;
      pendingMode.resolve('ask');
      await task;
      expect(effects).toEqual(operation === 'reply' ? ['read'] : []);
    });
  }
}
