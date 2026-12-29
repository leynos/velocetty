/** @file Exercise pane attribution and explicit clipboard consent without accessing system data. */
import {expect, test} from 'bun:test';
import {OSC52_PROMPT_TIMEOUT_MS} from '../../lib/utils/osc52';
import {createClipboardPresenter} from '../../lib/utils/osc52-prompt';
import {setupHappyDom} from '../testUtils/happy-dom';

function pane() {
  const container = document.createElement('div');
  document.body.append(container);
  return {container, isActive: () => true};
}

test('a second pane cannot cover a pending clipboard decision after the rate limit expires', async () => {
  const cleanup = await setupHappyDom();
  const confirmClipboardRead = createClipboardPresenter({schedule: () => () => {}}, OSC52_PROMPT_TIMEOUT_MS);
  const lifetime = new AbortController();
  try {
    const source = pane();
    const first = confirmClipboardRead(source, lifetime.signal);
    const second = confirmClipboardRead(pane(), lifetime.signal);
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(source.container.querySelector('dialog')).toBe(document.querySelector('dialog'));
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
  test(`clipboard decision applies once for ${choice}`, async () => {
    const cleanup = await setupHappyDom();
    const confirmClipboardRead = createClipboardPresenter({schedule: () => () => {}}, OSC52_PROMPT_TIMEOUT_MS);
    const lifetime = new AbortController();
    try {
      const pending = confirmClipboardRead(pane(), lifetime.signal);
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

test('background panes cannot prompt or complete an old decision after losing focus', async () => {
  const cleanup = await setupHappyDom();
  const confirmClipboardRead = createClipboardPresenter({schedule: () => () => {}}, OSC52_PROMPT_TIMEOUT_MS);
  const lifetime = new AbortController();
  try {
    let active = false;
    const source = {...pane(), isActive: () => active};
    expect(await confirmClipboardRead(source, lifetime.signal)).toBe(false);
    expect(document.querySelector('dialog')).toBeNull();
    active = true;
    const pending = confirmClipboardRead(source, lifetime.signal);
    active = false;
    const approve = source.container.querySelector<HTMLButtonElement>('dialog button:last-child');
    if (!approve) throw new Error('Missing decision button');
    approve.click();
    expect(await pending).toBe(false);
  } finally {
    lifetime.abort();
    cleanup();
  }
});

test('the timer denies an unanswered request after ten seconds and removes the dialog', async () => {
  const cleanup = await setupHappyDom();
  const lifetime = new AbortController();
  const timer = Promise.withResolvers<() => void>();
  let delayMs = 0;
  let cancelled = false;
  const present = createClipboardPresenter(
    {
      schedule: (deny, delay) => {
        delayMs = delay;
        timer.resolve(deny);
        return () => {
          cancelled = true;
        };
      }
    },
    OSC52_PROMPT_TIMEOUT_MS
  );
  try {
    const decision = present(pane(), lifetime.signal);
    const expire = await timer.promise;
    expect(delayMs).toBe(10_000);
    expire();
    expect(await decision).toBe(false);
    expect(cancelled).toBe(true);
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    lifetime.abort();
    cleanup();
  }
});
