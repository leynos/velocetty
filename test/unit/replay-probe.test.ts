/**
 * @file Verify replay probe clock injection and explicit teardown.
 * These tests exercise the lifecycle exposed by `probe.ts`, including cleanup
 * after publication and rejection when the mounted terminal is unavailable.
 */
import {expect, test} from 'bun:test';
import type {Terminal} from 'xterm';
import {z} from 'zod';
import {publishProbeInPage} from '../replay/probe';

function restoreGlobalProperty(name: string, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}

function saveGlobalProperties(names: readonly string[]) {
  const saved = names.map((name) => ({name, descriptor: Object.getOwnPropertyDescriptor(globalThis, name)}));
  return () => {
    for (const {name, descriptor} of saved) restoreGlobalProperty(name, descriptor);
  };
}

function terminalDouble(writes: Array<string | Uint8Array>): Terminal {
  const candidate = {
    write(chunk: string | Uint8Array, callback?: () => void) {
      writes.push(chunk);
      callback?.();
    },
    resize: () => {},
    reset: () => {}
  };
  return z
    .custom<Terminal>(
      (value) => z.object({write: z.function(), resize: z.function(), reset: z.function()}).safeParse(value).success
    )
    .parse(candidate);
}

function stubAnimationFrames() {
  const callbacks = new Map<number, FrameRequestCallback>();
  const cancelled: number[] = [];
  let nextFrameId = 1;
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      const frameId = nextFrameId;
      nextFrameId += 1;
      callbacks.set(frameId, callback);
      return frameId;
    }
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (frameId: number) => cancelled.push(frameId)
  });
  return {callbacks, cancelled};
}

test('the injected browser clock measures writes and uninstall restores the terminal', () => {
  const restoreGlobals = saveGlobalProperties([
    '__velocettyRestoreCapture',
    '__baudProbe',
    'requestAnimationFrame',
    'cancelAnimationFrame'
  ]);
  const writes: Array<string | Uint8Array> = [];
  const term = terminalDouble(writes);
  const originalWrite = term.write;
  const {callbacks, cancelled} = stubAnimationFrames();
  let callbackCompleted = false;
  let uninstallProbe: (() => void) | undefined;
  Object.defineProperty(globalThis, '__velocettyRestoreCapture', {
    value: {terminal: term},
    configurable: true
  });
  Reflect.deleteProperty(globalThis, '__baudProbe');

  try {
    publishProbeInPage({kind: 'sequence', values: [100, 200, 203, 111, 115, 117]});
    const probe = globalThis.__baudProbe;
    uninstallProbe = probe.uninstall;
    term.write('observed', () => {
      callbackCompleted = true;
    });

    expect(callbackCompleted).toBe(true);
    expect(probe.writes).toEqual([{data: 'observed', bytesHex: '6f62736572766564', lag: 3}]);
    const firstFrame = callbacks.get(1);
    expect(firstFrame).toBeDefined();
    firstFrame?.(999);
    expect(probe.frames).toEqual([11]);

    // These invalid UTF-8 bytes cannot survive a decode and re-encode.
    const binary = new Uint8Array([0, 128, 255, 65]);
    term.write(binary);
    expect(probe.writes.at(-1)).toMatchObject({bytesHex: '0080ff41', lag: 2});

    const pendingFrame = callbacks.get(2);
    expect(pendingFrame).toBeDefined();
    probe.uninstall();
    pendingFrame?.(1000);

    expect(cancelled).toEqual([2]);
    expect(term.write).toBe(originalWrite);
    expect(probe.frames).toEqual([11]);
    expect(Object.hasOwn(globalThis, '__baudProbe')).toBe(false);
    term.write('after uninstall');
    expect(writes).toEqual(['observed', binary, 'after uninstall']);
    expect(probe.writes).toHaveLength(2);
  } finally {
    if (uninstallProbe) uninstallProbe();
    restoreGlobals();
  }
});

test('probe installation without a mounted terminal fails before publishing state', () => {
  const previousCapture = Object.getOwnPropertyDescriptor(globalThis, '__velocettyRestoreCapture');
  const previousProbe = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  Reflect.deleteProperty(globalThis, '__velocettyRestoreCapture');
  Reflect.deleteProperty(globalThis, '__baudProbe');

  try {
    expect(() => publishProbeInPage({kind: 'performance'})).toThrow('No active terminal');
    expect(Object.hasOwn(globalThis, '__baudProbe')).toBe(false);
  } finally {
    restoreGlobalProperty('__velocettyRestoreCapture', previousCapture);
    restoreGlobalProperty('__baudProbe', previousProbe);
  }
});
