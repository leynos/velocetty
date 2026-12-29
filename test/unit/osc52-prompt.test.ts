/** @file Exercise pane attribution and explicit clipboard consent without accessing system data. */
import {expect, test} from 'bun:test';
import {confirmClipboardRead} from '../../lib/utils/osc52-prompt';
import {setupHappyDom} from '../testUtils/happy-dom';

test('a second pane cannot cover a pending clipboard decision after the rate limit expires', async () => {
  const cleanup = await setupHappyDom();
  const lifetime = new AbortController();
  try {
    const first = confirmClipboardRead('alpha', lifetime.signal);
    const second = confirmClipboardRead('beta', lifetime.signal);
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(document.querySelector('dialog')?.textContent).toContain('alpha');
    expect(await second).toBe(false);
    lifetime.abort();
    expect(await first).toBe(false);
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    lifetime.abort();
    cleanup();
  }
});

for (const choice of ['Deny', 'Send once']) {
  test('clipboard decision applies once for ' + choice, async () => {
    const cleanup = await setupHappyDom();
    const lifetime = new AbortController();
    try {
      const pending = confirmClipboardRead('alpha', lifetime.signal);
      const button = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
        (item) => item.textContent === choice
      );
      if (!button) throw new Error('Missing decision button');
      button.click();
      expect(await pending).toBe(choice === 'Send once');
      expect(document.querySelector('dialog')).toBeNull();
    } finally {
      lifetime.abort();
      cleanup();
    }
  });
}
