/** @file Exercise pane attribution and explicit clipboard consent without accessing system data.
 * Exercise createClipboardPresenter from osc52-prompt.ts in a synthetic pane.
 */
import {expect, spyOn, test} from 'bun:test';
import {OSC52_PROMPT_TIMEOUT_MS} from '../../lib/utils/osc52';
import {createClipboardPresenter} from '../../lib/utils/osc52-prompt';
import {setupHappyDom} from '../testUtils/happy-dom';

function focusTerminal(container: HTMLElement) {
  const terminal = document.createElement('textarea');
  container.append(terminal);
  terminal.focus();
  return terminal;
}

function pane() {
  const container = document.createElement('div');
  document.body.append(container);
  return {container, isActive: () => true};
}

test('consent is presented in its requesting pane and closes when the pane is cancelled', async () => {
  const cleanup = await setupHappyDom();
  const confirmClipboardRead = createClipboardPresenter({schedule: () => () => {}}, OSC52_PROMPT_TIMEOUT_MS);
  const lifetime = new AbortController();
  try {
    const source = pane();
    const pending = confirmClipboardRead(source, lifetime.signal);
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(source.container.querySelector('dialog')).toBe(document.querySelector('dialog'));
    lifetime.abort();
    expect(await pending).toBe(false);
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
      const source = pane();
      const terminal = focusTerminal(source.container);
      const pending = confirmClipboardRead(source, lifetime.signal);
      const button = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
        (item) => item.textContent === choice
      );
      if (!button) throw new Error('Missing decision button');
      button.focus();
      button.click();
      expect(document.activeElement).toBe(terminal);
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
    focusTerminal(source.container);
    const pending = confirmClipboardRead(source, lifetime.signal);
    active = false;
    const sibling = focusTerminal(pane().container);
    const approve = source.container.querySelector<HTMLButtonElement>('dialog button:last-child');
    if (!approve) throw new Error('Missing decision button');
    approve.click();
    expect(document.activeElement).toBe(sibling);
    expect(await pending).toBe(false);
  } finally {
    lifetime.abort();
    cleanup();
  }
});

test('the timer reports expiry after ten seconds and removes the dialog', async () => {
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
    const source = pane();
    const terminal = focusTerminal(source.container);
    const decision = present(source, lifetime.signal);
    source.container.querySelector('button')?.focus();
    const expire = await timer.promise;
    expect(delayMs).toBe(10_000);
    expire();
    expect(await decision).toBe('prompt-expired');
    expect(cancelled).toBe(true);
    expect(document.activeElement).toBe(terminal);
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    lifetime.abort();
    cleanup();
  }
});

test('a dialog presentation failure is distinct from refusal and restores owned focus', async () => {
  const cleanup = await setupHappyDom();
  const lifetime = new AbortController();
  const terminalContainer = pane();
  const terminal = focusTerminal(terminalContainer.container);
  let cancelled = false;
  // SAFETY: the prototype comes from a dialog created by this Happy DOM document.
  const dialogPrototype = Object.getPrototypeOf(document.createElement('dialog')) as HTMLDialogElement;
  const show = spyOn(dialogPrototype, 'show').mockImplementation(function (this: HTMLDialogElement) {
    this.querySelector('button')?.focus();
    throw new Error('synthetic dialog failure');
  });
  const present = createClipboardPresenter(
    {
      schedule: () => () => {
        cancelled = true;
      }
    },
    OSC52_PROMPT_TIMEOUT_MS
  );

  try {
    expect(await present(terminalContainer, lifetime.signal)).toBe('prompt-failed');
    expect(document.activeElement).toBe(terminal);
    expect(document.querySelector('dialog')).toBeNull();
    expect(cancelled).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  } finally {
    show.mockRestore();
    lifetime.abort();
    cleanup();
  }
});
