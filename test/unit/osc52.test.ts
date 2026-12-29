/** @file Clipboard consent, bounds and pane ownership using in-memory ports. */
import {expect, test} from 'bun:test';
import {paneClipboard, promptLimiter, type ClipboardMode} from '../../lib/utils/osc52';
import {decode, encode, parseRequest} from '../../lib/utils/osc52-protocol';
import type {ClipboardDiagnostic, ClipboardReply} from '../../lib/utils/osc52-types';

const protocol = {decode, encode, parseRequest};

function fixture(mode: ClipboardMode = 'off', confirm = async (_signal: AbortSignal) => true, limit = promptLimiter()) {
  const replies: ClipboardReply[] = [];
  const writes: string[] = [];
  let reads = 0;
  let now = 0;
  const pane = paneClipboard(
    {
      ...protocol,
      mode: async () => mode,
      now: () => now,
      confirmRead: confirm,
      read: async () => {
        reads++;
        return 'é';
      },
      write: async (text) => {
        writes.push(text);
      },
      reply: (reply) => replies.push(reply)
    },
    limit
  );
  return {
    ...pane,
    replies,
    writes,
    reads: () => reads,
    advance: () => {
      now += 10_000;
    }
  };
}

test('disabled and write-only terminals never return clipboard data', async () => {
  for (const mode of ['off', 'write'] as const) {
    const pane = fixture(mode);
    await pane.handle('c;w6k=');
    await pane.handle('c;?');
    expect(pane.writes).toEqual(mode === 'write' ? ['é'] : []);
    expect(pane.reads()).toBe(0);
    expect(pane.replies).toEqual([]);
  }
});

test('ignore malformed, oversized and unsupported data', async () => {
  const pane = fixture('write');
  for (const value of ['c;', 'c;!', 'c;/w==', 'c;Zg', 'c;Zh==', 'p;YQ==', `c;${'AAAA'.repeat(21_846)}`])
    await pane.handle(value);
  expect(pane.writes).toEqual([]);
});

test('only the requesting pane receives an approved reply and prompts are rate limited', async () => {
  const limit = promptLimiter();
  const first = fixture('ask', async () => true, limit);
  let prompts = 0;
  const second = fixture(
    'ask',
    async () => {
      prompts++;
      return false;
    },
    limit
  );
  await Promise.all([first.handle('c;?'), second.handle(';?')]);
  expect(first.replies).toEqual([{selector: 'c', payload: 'w6k='}]);
  expect(prompts).toBe(0);
  second.advance();
  await second.handle(';?');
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
  const pending = pane.handle('c;?');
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
  const pending = pane.handle('c;?');
  await started.promise;
  pane.advance();
  decision.resolve(false);
  await pending;
  await pane.handle('c;?');
  expect(prompts).toBe(1);
  pane.advance();
  await pane.handle('c;?');
  expect(prompts).toBe(2);
});

for (const action of ['revoke', 'dispose'] as const) {
  test(`${action} during a pending read suppresses its reply`, async () => {
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<string>();
    let mode: ClipboardMode = 'ask';
    const replies: ClipboardReply[] = [];
    const pane = paneClipboard(
      {
        ...protocol,
        mode: async () => mode,
        now: () => 0,
        confirmRead: async () => true,
        read: () => {
          started.resolve();
          return result.promise;
        },
        write: async () => {},
        reply: (reply) => replies.push(reply)
      },
      promptLimiter()
    );
    const pending = pane.handle('c;?');
    await started.promise;
    if (action === 'dispose') pane.dispose();
    else mode = 'off';
    result.resolve('fixture');
    await pending;
    expect(replies).toEqual([]);
  });
}

test('inactive requests leave the window budget available and diagnostics omit port data', async () => {
  const failures: ClipboardDiagnostic[] = [];
  let replies = 0;
  let active = false;
  let prompts = 0;
  const pane = paneClipboard(
    {
      ...protocol,
      mode: async () => 'ask',
      isActive: () => active,
      now: () => 0,
      confirmRead: async () => {
        prompts++;
        return true;
      },
      read: async () => {
        throw new Error('private fixture');
      },
      reply: () => {
        replies++;
      },
      write: async () => {},
      report: (reason) => failures.push(reason)
    },
    promptLimiter()
  );
  await pane.handle('c;?');
  expect(prompts).toBe(0);
  active = true;
  await pane.handle('c;?');
  expect(prompts).toBe(1);
  expect(failures).toEqual(['pane-inactive', 'granted', 'port-failure']);
  expect(replies).toBe(0);
});
