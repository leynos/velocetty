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
  const record = {observed: 0, disconnected: 0};
  class RecordingObserver {
    observe() {
      record.observed += 1;
      if (shouldThrowOnObserve) throw new Error('observer setup failed');
    }
    disconnect() {
      record.disconnected += 1;
    }
  }
  Object.defineProperty(windowApi, 'MutationObserver', {configurable: true, value: RecordingObserver});
  return {record, restore: () => restoreProperty(previous)};
};

test.serial('pollForElement rejects a pre-aborted signal before searching', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const controller = new AbortController();
  controller.abort();
  const query = spyOn(container, 'querySelector');

  try {
    await expect(pollForElement(container, 'span', {signal: controller.signal})).rejects.toHaveProperty(
      'name',
      'AbortError'
    );
    expect(query).not.toHaveBeenCalled();
  } finally {
    query.mockRestore();
    cleanup();
  }
});

test.serial('pollForElement abort releases its observer, timer and listener', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const controller = new AbortController();
  const observer = installRecordingObserver();
  const clearTimer = spyOn(globalThis, 'clearTimeout');
  const removeListener = spyOn(controller.signal, 'removeEventListener');

  try {
    const waiter = pollForElement(container, 'span', {signal: controller.signal});
    controller.abort();
    await expect(waiter).rejects.toHaveProperty('name', 'AbortError');
    expect(observer.record.observed).toBe(1);
    expect(observer.record.disconnected).toBe(1);
    expect(clearTimer).toHaveBeenCalledTimes(2);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  } finally {
    removeListener.mockRestore();
    clearTimer.mockRestore();
    observer.restore();
    cleanup();
  }
});

test.serial('pollForElement timeout releases its observer and listener', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const controller = new AbortController();
  const observer = installRecordingObserver();
  const removeListener = spyOn(controller.signal, 'removeEventListener');

  try {
    await expect(pollForElement(container, 'span', {timeoutMs: 20, signal: controller.signal})).rejects.toThrow(
      'pollForElement: "span" not found within 20 ms'
    );
    expect(observer.record.disconnected).toBe(1);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  } finally {
    removeListener.mockRestore();
    observer.restore();
    cleanup();
  }
});

test.serial('pollForElement success releases resources before later abort', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const controller = new AbortController();
  const observer = installRecordingObserver();

  try {
    const waiter = pollForElement<HTMLSpanElement>(container, 'span', {timeoutMs: 200, signal: controller.signal});
    container.append(document.createElement('span'));
    const element = await waiter;
    expect(element.tagName).toBe('SPAN');
    expect(observer.record.disconnected).toBe(1);
    controller.abort();
    expect(observer.record.disconnected).toBe(1);
  } finally {
    observer.restore();
    cleanup();
  }
});

test.serial('pollForElement preserves observer setup failures and releases resources', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const observer = installRecordingObserver(true);
  const clearTimer = spyOn(globalThis, 'clearTimeout');

  try {
    await expect(pollForElement(container, 'span')).rejects.toThrow('observer setup failed');
    expect(observer.record.disconnected).toBe(1);
    expect(clearTimer).toHaveBeenCalledTimes(1);
  } finally {
    clearTimer.mockRestore();
    observer.restore();
    cleanup();
  }
});

test.serial('pollForElement accepts a numeric timeout used by pending regression coverage', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  try {
    await expect(pollForElement(container, 'span', 1)).rejects.toThrow('pollForElement: "span" not found within 1 ms');
  } finally {
    cleanup();
  }
});
