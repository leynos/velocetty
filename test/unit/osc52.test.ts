/** @file Exercise clipboard policy through semantic read and write operations.
 * Drive paneClipboard in osc52.ts with fake permission and clipboard ports.
 */
import {expect, test} from 'bun:test';
import {
  paneClipboard,
  createWindowClipboardConsentLimiter,
  type ClipboardConsentDecision,
  type ClipboardPolicyOutcome,
  type ClipboardMode
} from '../../lib/utils/osc52';

const askMode = async () => 'ask' as const;

function fixture(
  mode: ClipboardMode = 'off',
  confirm: (signal: AbortSignal) => Promise<ClipboardConsentDecision> = async () => true,
  limit = createWindowClipboardConsentLimiter()
) {
  const replies: string[] = [];
  const writes: string[] = [];
  const outcomes: ClipboardPolicyOutcome[] = [];
  let reads = 0;
  let now = 0;
  const readMode = async () => mode;
  const pane = paneClipboard(
    {
      isActive: () => true,
      mode: readMode,
      now: () => now,
      confirmRead: confirm,
      read: async () => {
        reads++;
        return 'synthetic text';
      }
    },
    {
      isActive: () => true,
      mode: readMode,
      write: async (text) => {
        writes.push(text);
      }
    },
    limit
  );
  return {
    ...pane,
    diagnostics: outcomes,
    replies,
    writes,
    reads: () => reads,
    write: async (text: string) => {
      const outcome = await pane.write(text);
      outcomes.push(outcome);
      return outcome;
    },
    replyWithApprovedClipboardText: async () => {
      const outcome = await pane.replyWithApprovedClipboardText((text) => replies.push(text));
      outcomes.push(outcome);
      return outcome;
    },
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
    expect(pane.diagnostics).toEqual([mode === 'write' ? 'granted' : 'mode-denied', 'mode-denied']);
  }
});

test('an approved query returns plain text only through its supplied reply port', async () => {
  const pane = fixture('ask');
  await pane.replyWithApprovedClipboardText();
  expect(pane.replies).toEqual(['synthetic text']);
  expect(pane.diagnostics).toEqual(['granted']);
});

test('only an explicit true consent decision can read and reply with clipboard text', async () => {
  for (const decision of [false, 'prompt-expired', 'prompt-failed'] as const) {
    const pane = fixture('ask', async () => decision);
    await pane.replyWithApprovedClipboardText();

    expect(pane.reads()).toBe(0);
    expect(pane.replies).toEqual([]);
    expect(pane.diagnostics).toEqual([decision === false ? 'prompt-refused' : decision]);
  }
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
  expect(first.diagnostics).toEqual(['granted']);
  expect(prompts).toBe(0);
  expect(second.replies).toEqual([]);
  expect(second.diagnostics).toContain('prompt-rate-limited');
  second.advance();
  await second.replyWithApprovedClipboardText();
  expect(prompts).toBe(1);
  expect(second.replies).toEqual([]);
  expect(second.reads()).toBe(0);
});

test('pane disposal cancels the read and starts the shared cooldown', async () => {
  const limiter = createWindowClipboardConsentLimiter();
  const started = Promise.withResolvers<void>();
  const pane = fixture(
    'ask',
    (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(true));
        started.resolve();
      }),
    limiter
  );
  const pending = pane.replyWithApprovedClipboardText();
  await started.promise;
  pane.dispose();
  await pending;
  expect(pane.reads()).toBe(0);
  expect(pane.replies).toEqual([]);
  expect(pane.diagnostics).toEqual(['pane-disposed']);

  const sibling = fixture('ask', async () => true, limiter);
  await sibling.replyWithApprovedClipboardText();
  expect(sibling.diagnostics).toContain('prompt-rate-limited');
  expect(sibling.reads()).toBe(0);
  sibling.advance();
  await sibling.replyWithApprovedClipboardText();
  expect(sibling.replies).toEqual(['synthetic text']);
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
  expect(pane.diagnostics).toEqual(['prompt-refused', 'prompt-rate-limited']);
  expect(prompts).toBe(1);
  pane.advance();
  await pane.replyWithApprovedClipboardText();
  expect(pane.diagnostics).toEqual(['prompt-refused', 'prompt-rate-limited', 'prompt-refused']);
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
        isActive: () => true,
        mode: readMode,
        now: () => 0,
        confirmRead: async () => true,
        read: () => {
          started.resolve();
          return result.promise;
        }
      },
      {
        isActive: () => true,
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
  const outcomes: ClipboardPolicyOutcome[] = [];
  let active = false;
  let prompts = 0;
  let replies = 0;
  const pane = paneClipboard(
    {
      mode: askMode,
      isActive: () => active,
      now: () => 0,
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
      write: async () => {}
    },
    createWindowClipboardConsentLimiter()
  );
  outcomes.push(
    await pane.replyWithApprovedClipboardText(() => {
      replies++;
    })
  );
  expect(prompts).toBe(0);
  active = true;
  outcomes.push(
    await pane.replyWithApprovedClipboardText(() => {
      replies++;
    })
  );
  expect(prompts).toBe(1);
  expect(outcomes).toEqual(['pane-inactive', 'port-failure']);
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

test('an unknown runtime mode denies both operations before any side effect', async () => {
  let prompts = 0;
  // SAFETY: Only this fixture bypasses the type to exercise validation of an unknown runtime value.
  const pane = fixture('always' as ClipboardMode, async () => {
    prompts++;
    return true;
  });
  expect(await pane.write('synthetic')).toBe('mode-denied');
  expect(await pane.replyWithApprovedClipboardText()).toBe('mode-denied');
  expect(pane.writes).toEqual([]);
  expect(pane.reads()).toBe(0);
  expect(pane.replies).toEqual([]);
  expect(prompts).toBe(0);
});

test('an inactive pane leaves the shared prompt cooldown untouched', async () => {
  const limit = createWindowClipboardConsentLimiter();
  const signal = new AbortController().signal;
  let prompts = 0;
  const ports = {
    now: () => 0,
    isActive: () => false,
    confirmRead: async () => {
      prompts++;
      return true;
    }
  };
  expect(await limit(ports, signal)).toEqual({ok: false, reason: 'pane-inactive'});
  expect(prompts).toBe(0);
  expect(await limit({...ports, isActive: () => true}, signal)).toEqual({ok: true, value: true});
  expect(prompts).toBe(1);
});
