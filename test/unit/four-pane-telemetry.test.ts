/** @file Check four-pane metering and pane reads without launching Electron. */
import {expect, test} from 'bun:test';
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import {z} from 'zod';
import {attach, takeIntervalSnapshot} from '../replay/four-pane/telemetry';
import {isOnScreen, registerPaneTerminals, samplePanes} from '../replay/four-pane/observe';

function fakePage() {
  return z
    .custom<Page>((candidate) => z.object({evaluate: z.function()}).safeParse(candidate).success)
    .parse({evaluate: async <T>(read: () => T) => read()});
}

function registeredTerm(host: Element) {
  return globalThis.measuredPanes?.get(host);
}

test('the interval snapshot resets callback latencies and peak parser bytes', async () => {
  const oldRegistry = globalThis.measuredPanes;
  const oldStats = globalThis.fourPaneStats;
  const callbacks: (() => void)[] = [];
  const host = z.custom<Element>((candidate) => z.object({}).safeParse(candidate).success).parse({});
  const term = z
    .custom<Terminal>((candidate) => z.object({write: z.function()}).safeParse(candidate).success)
    .parse({
      write: (_data: string | Uint8Array, callback?: () => void) => {
        if (callback) callbacks.push(callback);
      }
    });
  try {
    globalThis.measuredPanes = new WeakMap([[host, term]]);
    globalThis.fourPaneStats = {frames: [10, 20], meters: []};
    attach(host);
    let completed = 0;
    term.write('é', () => completed++);
    term.write(Uint8Array.of(1, 2, 3), () => completed++);
    const first = await takeIntervalSnapshot(fakePage());
    expect(first.frames).toMatchObject({count: 2, p95: 20});
    expect(first.panes[0]).toMatchObject({
      pendingParserBytes: 5,
      peakParserBytes: 5,
      bytesSubmitted: 5,
      callbackLatencyMs: {count: 0}
    });
    expect(completed).toBe(0);
    callbacks.shift()?.();
    expect(completed).toBe(1);
    const second = await takeIntervalSnapshot(fakePage());
    expect(second.frames).toEqual({count: 0});
    expect(second.panes[0]).toMatchObject({
      pendingParserBytes: 3,
      peakParserBytes: 5,
      bytesSubmitted: 0,
      callbackLatencyMs: {count: 1}
    });
    const empty = await takeIntervalSnapshot(fakePage());
    expect(empty.panes[0]).toMatchObject({
      pendingParserBytes: 3,
      peakParserBytes: 3,
      bytesSubmitted: 0,
      callbackLatencyMs: {count: 0}
    });
    callbacks.shift()?.();
    const complete = await takeIntervalSnapshot(fakePage());
    expect(complete.panes[0]).toMatchObject({
      pendingParserBytes: 0,
      peakParserBytes: 3,
      bytesSubmitted: 0,
      callbackLatencyMs: {count: 1}
    });
    expect(completed).toBe(2);
  } finally {
    globalThis.measuredPanes = oldRegistry;
    globalThis.fourPaneStats = oldStats;
  }
});

test('pane sampling excludes off-screen terminals without registering them', async () => {
  const oldRegistry = globalThis.measuredPanes;
  const oldMount = globalThis.fourPaneMount;
  const oldReader = globalThis.fourPaneGeneration;
  const oldGenerations = globalThis.fourPaneTerminalGenerations;
  const oldGenerationCounter = globalThis.nextFourPaneTerminalGeneration;
  const oldDpr = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  const mountedTerm = z
    .custom<Terminal>((candidate) => z.object({buffer: z.object({active: z.object({})})}).safeParse(candidate).success)
    .parse({
      buffer: {
        active: {viewportY: 0, baseY: 0, cursorX: 1, cursorY: 2, getLine: () => ({translateToString: () => 'ok'})}
      },
      options: {fontSize: 10, theme: {}},
      rows: 1,
      cols: 2,
      write: () => {}
    });
  const host = z
    .custom<Element>((candidate) => z.object({querySelector: z.function()}).safeParse(candidate).success)
    .parse({
      __reactFiber$test: {
        stateNode: {
          term: mountedTerm,
          props: {uid: 'test-terminal'}
        }
      },
      querySelector: () => null
    });
  const active = {boundingBox: async () => ({x: 0}), evaluate: async <T>(read: (host: Element) => T) => read(host)};
  const hidden = {
    boundingBox: async () => ({x: -50}),
    evaluate: async () => {
      throw new Error('Off-screen terminal was queried');
    }
  };
  const page = z
    .custom<Page>((candidate) => z.object({locator: z.function()}).safeParse(candidate).success)
    .parse({evaluate: async (run: () => void) => run(), locator: () => ({all: async () => [active, hidden]})});
  try {
    globalThis.measuredPanes = undefined;
    Object.defineProperty(globalThis, 'devicePixelRatio', {value: 1, configurable: true});
    expect(isOnScreen(null)).toBe(false);
    expect(isOnScreen({x: -1})).toBe(false);
    expect(isOnScreen({x: 0})).toBe(true);
    expect(await samplePanes(page)).toMatchObject([{cols: 2, rows: 1, lines: ['ok']}]);
    expect(globalThis.measuredPanes).toBeUndefined();
    await registerPaneTerminals(page);
    expect(registeredTerm(host)).toBe(mountedTerm);
  } finally {
    globalThis.measuredPanes = oldRegistry;
    globalThis.fourPaneMount = oldMount;
    globalThis.fourPaneGeneration = oldReader;
    globalThis.fourPaneTerminalGenerations = oldGenerations;
    globalThis.nextFourPaneTerminalGeneration = oldGenerationCounter;
    if (oldDpr) Object.defineProperty(globalThis, 'devicePixelRatio', oldDpr);
    else Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  }
});
