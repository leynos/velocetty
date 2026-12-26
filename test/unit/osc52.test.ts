/** @file Clipboard consent, bounds and pane ownership using in-memory ports. */
import {expect, test} from 'bun:test';
import {paneClipboard, promptLimiter, type ClipboardMode} from '../../lib/utils/osc52';

function fixture(mode: ClipboardMode = 'off', confirm = async (_signal: AbortSignal) => true, limit = promptLimiter()) {
  const replies: string[] = [];
  const writes: string[] = [];
  let reads = 0;
  let now = 0;
  const pane = paneClipboard(
    {
      mode: () => mode,
      now: () => now,
      confirmRead: confirm,
      read: async () => {
        reads++;
        return 'é';
      },
      write: async (text) => {
        writes.push(text);
      },
      reply: (data) => replies.push(data)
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
  for (const value of ['c;', 'c;!', 'c;/w==', 'c;Zg', 'c;Zh==', 'p;YQ==', 'c;' + 'AAAA'.repeat(21_846)])
    await pane.handle(value);
  expect(pane.writes).toEqual([]);
});

test('only the requesting pane receives an approved reply and prompts are rate limited', async () => {
  const limit = promptLimiter();
  const first = fixture('ask', async () => true, limit);
  const second = fixture('ask', async () => false, limit);
  await Promise.all([first.handle('c;?'), second.handle(';?')]);
  expect(first.replies).toEqual(['\x1B]52;c;w6k=\x1B\\']);
  second.advance();
  await second.handle(';?');
  expect(second.replies).toEqual([]);
  expect(second.reads()).toBe(0);
});

test('pane disposal cancels pending consent before reading', async () => {
  const pane = fixture(
    'ask',
    (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(true)))
  );
  const pending = pane.handle('c;?');
  pane.dispose();
  await pending;
  expect(pane.reads()).toBe(0);
  expect(pane.replies).toEqual([]);
});
