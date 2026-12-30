/** @file Verify that a later resize restarts the mounted pane's fit debounce. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {z} from 'zod';
import {setupHappyDom} from '../testUtils/happy-dom';
import {waitForFit} from '../replay/pty-fit';

const noResizeNotification = () => {};
const replaceGlobal = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, {value, configurable: true});

function controlledResizeClock() {
  const names = ['ResizeObserver', 'setTimeout', 'clearTimeout', 'requestAnimationFrame'] as const;
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const timers = new Map<number, {at: number; run: () => void}>();
  let clock = 0;
  let nextId = 0;
  let notify = noResizeNotification;
  let disconnected = false;
  replaceGlobal('setTimeout', (run: () => void, ms: number) => {
    const id = ++nextId;
    timers.set(id, {at: clock + ms, run});
    return id;
  });
  replaceGlobal('clearTimeout', (id: number) => {
    timers.delete(id);
  });
  replaceGlobal('requestAnimationFrame', (run: (time: number) => void) => {
    run(clock);
    return 1;
  });
  replaceGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {
        notify();
      }
      disconnect() {
        disconnected = true;
      }
    }
  );
  return {
    notifyResize: () => notify(),
    isDisconnected: () => disconnected,
    pendingTimers: () => timers.size,
    advance: (ms: number) => {
      clock += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= clock) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    restore: () => {
      for (const [index, name] of names.entries()) {
        const original = originals[index];
        if (original) Object.defineProperty(globalThis, name, original);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  };
}

function pageForWrapper(wrapper: HTMLElement): Page {
  return z
    .custom<Page>(() => true)
    .parse({
      locator: () => ({
        first: () => ({
          evaluate: async (callback: (node: HTMLElement, delay: number) => Promise<void>, delay: number) =>
            callback(wrapper, delay)
        })
      })
    });
}

test('waitForFit resolves only after the final resize has been quiet', async () => {
  const cleanup = await setupHappyDom();
  Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
  const clock = controlledResizeClock();
  try {
    let settled = false;
    const waiting = waitForFit(pageForWrapper(document.createElement('div')), 30).then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(clock.pendingTimers()).toBe(1);
    clock.advance(20);
    clock.notifyResize();
    clock.advance(29);
    expect(settled).toBe(false);
    expect(clock.isDisconnected()).toBe(false);
    clock.advance(1);
    await waiting;
    expect(settled).toBe(true);
    expect(clock.isDisconnected()).toBe(true);
  } finally {
    clock.restore();
    cleanup();
  }
});
