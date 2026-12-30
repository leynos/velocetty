/**
 * @file Verifies DOM polling helpers remain portable across Bun and Happy DOM
 * runtime combinations.
 */
import {expect, spyOn, test} from 'bun:test';

import {setupHappyDom} from '../testUtils/happy-dom';
import {pollForElement} from '../testUtils/poll-for';

type PropertySnapshot = {
  descriptor?: PropertyDescriptor;
  hadOwn: boolean;
  target: PropertySnapshotTarget;
};

type PropertySnapshotTarget = typeof globalThis | Window;

const snapshotProperty = (target: PropertySnapshotTarget): PropertySnapshot => ({
  descriptor: Object.getOwnPropertyDescriptor(target, 'MutationObserver'),
  hadOwn: Object.hasOwn(target, 'MutationObserver'),
  target
});

const restoreProperty = ({target, hadOwn, descriptor}: PropertySnapshot) => {
  if (hadOwn && descriptor) {
    Object.defineProperty(target, 'MutationObserver', descriptor);
    return;
  }

  Reflect.deleteProperty(target, 'MutationObserver');
};

test('pollForElement uses the container window MutationObserver when globalThis lacks one', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const globalMutationObserver = snapshotProperty(globalThis);

  try {
    document.body.append(container);
    Reflect.deleteProperty(globalThis, 'MutationObserver');

    const waiter = pollForElement(container, 'span', {timeoutMs: 250});
    globalThis.setTimeout(() => {
      container.append(document.createElement('span'));
    }, 0);

    const element = await waiter;
    expect(element.tagName).toBe('SPAN');
  } finally {
    restoreProperty(globalMutationObserver);
    container.remove();
    cleanup();
  }
});

test('pollForElement falls back to active polling when no MutationObserver is available', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const globalMutationObserver = snapshotProperty(globalThis);
  const windowApi = globalThis.window;
  const windowMutationObserver = snapshotProperty(windowApi);

  try {
    document.body.append(container);
    Reflect.deleteProperty(globalThis, 'MutationObserver');
    Object.defineProperty(windowApi, 'MutationObserver', {
      configurable: true,
      value: undefined
    });

    const waiter = pollForElement(container, 'button[title="delayed"]', {timeoutMs: 250});
    globalThis.setTimeout(() => {
      const button = document.createElement('button');
      button.title = 'delayed';
      container.append(button);
    }, 0);

    const element = await waiter;
    expect(element.getAttribute('title')).toBe('delayed');
  } finally {
    restoreProperty(windowMutationObserver);
    restoreProperty(globalMutationObserver);
    container.remove();
    cleanup();
  }
});

/** Records observer release while retaining the utility's polling backstop. */
const installRecordingObserver = (shouldThrowOnObserve = false) => {
  const windowApi = globalThis.window;
  const previous = snapshotProperty(windowApi);
  const record = {created: 0, observed: 0, disconnected: 0};
  let notify: () => void;
  class RecordingObserver {
    constructor(callback: () => void) {
      record.created += 1;
      notify = callback;
    }
    observe() {
      record.observed += 1;
      if (shouldThrowOnObserve) throw new Error('observer setup failed');
    }
    disconnect() {
      record.disconnected += 1;
    }
  }
  Object.defineProperty(windowApi, 'MutationObserver', {configurable: true, value: RecordingObserver});
  return {record, notify: () => notify(), restore: () => restoreProperty(previous)};
};

async function expectAbort(waiter: Promise<Element>, reason: symbol) {
  await expect(waiter).rejects.toMatchObject({name: 'AbortError', cause: reason});
  const rejection: unknown = await waiter.catch((error: unknown) => error);
  expect(rejection).toBeInstanceOf(DOMException);
  expect(Object.getOwnPropertyDescriptor(rejection, 'cause')).toMatchObject({enumerable: false, value: reason});
}

test.serial('pollForElement rejects a pre-aborted signal before searching', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const controller = new AbortController();
  const reason = Symbol('before lookup');
  controller.abort(reason);
  const query = spyOn(container, 'querySelector');
  const observer = installRecordingObserver();
  const timer = spyOn(globalThis, 'setTimeout');

  try {
    await expectAbort(pollForElement(container, 'span', {signal: controller.signal}), reason);
    expect(query).not.toHaveBeenCalled();
    expect(observer.record.created).toBe(0);
    expect(timer).not.toHaveBeenCalled();
  } finally {
    timer.mockRestore();
    observer.restore();
    query.mockRestore();
    cleanup();
  }
});

for (const outcome of ['abort', 'timeout', 'success', 'observer failure'] as const) {
  test.serial(`pollForElement releases all acquired resources on ${outcome}`, async () => {
    const cleanup = await setupHappyDom();
    const container = document.createElement('div');
    const controller = new AbortController();
    const observer = installRecordingObserver(outcome === 'observer failure');
    const startTimer = spyOn(globalThis, 'setTimeout');
    const clearTimer = spyOn(globalThis, 'clearTimeout');
    const addListener = spyOn(controller.signal, 'addEventListener');
    const removeListener = spyOn(controller.signal, 'removeEventListener');

    try {
      // Expire before the 16 ms polling backstop so both handles are known.
      const timeoutMs = outcome === 'timeout' ? 5 : 200;
      const waiter = pollForElement(container, 'span', {timeoutMs, signal: controller.signal});
      const handles = startTimer.mock.results.map((result) => result.value);
      expect(handles).toHaveLength(outcome === 'observer failure' ? 1 : 2);
      if (outcome === 'abort') {
        const reason = Symbol('while waiting');
        controller.abort(reason);
        await expectAbort(waiter, reason);
      } else if (outcome === 'timeout') {
        await expect(waiter).rejects.toThrow('pollForElement: "span" not found within 5 ms');
      } else if (outcome === 'success') {
        const span = document.createElement('span');
        container.append(span);
        observer.notify();
        expect(await waiter).toBe(span);
      } else {
        await expect(waiter).rejects.toThrow('observer setup failed');
      }
      expect(observer.record).toEqual({created: 1, observed: 1, disconnected: 1});
      for (const handle of handles) expect(clearTimer).toHaveBeenCalledWith(handle);
      expect(addListener).toHaveBeenCalledWith('abort', expect.any(Function), {once: true});
      expect(removeListener).toHaveBeenCalledWith('abort', addListener.mock.calls[0]?.[1]);
      controller.abort();
      expect(observer.record.disconnected).toBe(1);
    } finally {
      removeListener.mockRestore();
      addListener.mockRestore();
      clearTimer.mockRestore();
      startTimer.mockRestore();
      observer.restore();
      cleanup();
    }
  });
}

test.serial('pollForElement accepts a numeric timeout used by pending regression coverage', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  try {
    await expect(pollForElement(container, 'span', 1)).rejects.toThrow('pollForElement: "span" not found within 1 ms');
  } finally {
    cleanup();
  }
});
