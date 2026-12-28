/**
 * @file Check explicit four-pane instrumentation handles and pane reads.
 * Fake page and terminal objects exercise meter updates, read/reset separation
 * and visible-pane registration without launching Electron.
 */
import {expect, spyOn, test} from 'bun:test';
import type {Terminal} from '@xterm/xterm';
import type {Locator, Page} from 'playwright';
import {z} from 'zod';
import {attach, instrument, readIntervalSnapshot, drainInterval} from '../replay/four-pane/telemetry';
import {isOnScreen, registerPaneTerminals, samplePanes} from '../replay/four-pane/observe';

function terminalWithWrites(callbacks: Array<() => void>) {
  return z
    .custom<Terminal>((candidate) => z.object({write: z.function()}).safeParse(candidate).success)
    .parse({
      write: (_data: string | Uint8Array, callback?: () => void) => {
        if (callback) callbacks.push(callback);
      }
    });
}

function hostWithTerminal(term: Terminal, uid: string) {
  const host = z.custom<Element>((candidate) => z.object({}).safeParse(candidate).success).parse({});
  Object.defineProperty(host, '__reactFiber$test', {value: {stateNode: {term, props: {uid}}}});
  return host;
}

function paneLocator(host: Element, x = 0) {
  return z
    .custom<Locator>(
      (candidate) => z.object({boundingBox: z.function(), evaluate: z.function()}).safeParse(candidate).success
    )
    .parse({
      boundingBox: async () => ({x}),
      evaluate: async <Argument, Result>(query: (element: Element, argument: Argument) => Result, argument: Argument) =>
        query(host, argument)
    });
}

function fakePage(panes: readonly Locator[]) {
  return z
    .custom<Page>((candidate) => z.object({evaluate: z.function(), locator: z.function()}).safeParse(candidate).success)
    .parse({
      evaluate: async <Argument, Result>(query: (argument: Argument) => Result, argument: Argument) => query(argument),
      locator: () => ({all: async () => panes})
    });
}

test('the next interval retains writes and callbacks during snapshot delivery', async () => {
  const callbacks: Array<() => void> = [];
  const terms = Array.from({length: 4}, (_value, index) => terminalWithWrites(index === 0 ? callbacks : []));
  const panes = terms.map((term, index) => paneLocator(hostWithTerminal(term, `pane-${index}`)));
  const page = fakePage(panes);
  const oldMount = globalThis.fourPaneMount;
  const previousFrameRequest = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  Object.defineProperty(globalThis, 'requestAnimationFrame', {value: () => 0, configurable: true});
  let now = 100;
  const clock = spyOn(performance, 'now').mockImplementation(() => now);
  let handle: Awaited<ReturnType<typeof instrument>> | undefined;
  try {
    handle = await instrument(page);
    expect(handle.panes.map(({index}) => index)).toEqual([0, 1, 2, 3]);
    let completed = 0;
    terms[0]?.write('é', () => completed++);
    terms[0]?.write(Uint8Array.of(1, 2, 3), () => completed++);

    const first = await readIntervalSnapshot(handle);
    const repeatedRead = await readIntervalSnapshot(handle);
    expect(first).toEqual(repeatedRead);
    expect(first.panes[0]).toMatchObject({
      pendingParserBytes: 5,
      peakParserBytes: 5,
      bytesSubmitted: 5,
      callbackLatencyMs: {count: 0}
    });
    expect(completed).toBe(0);

    const boundary = drainInterval(handle);
    now += 31_000;
    // The fake locator has executed the page function, but its result is still in flight.
    callbacks.shift()?.();
    terms[0]?.write('x');
    expect(await boundary).toEqual(first);
    const afterReset = await readIntervalSnapshot(handle);
    expect(afterReset.frames).toEqual({count: 0});
    expect(afterReset.panes[0]).toMatchObject({
      peakIdleMs: 31_000,
      pendingParserBytes: 4,
      peakParserBytes: 5,
      bytesSubmitted: 1,
      callbackLatencyMs: {count: 1}
    });
    expect(completed).toBe(1);

    now += 35_000;
    await handle.sample('begin');
    const ready = await readIntervalSnapshot(handle);
    expect(ready.panes[0]).toMatchObject({pendingParserBytes: 4, peakParserBytes: 4, bytesSubmitted: 0, peakIdleMs: 0});
    now += 500;
    callbacks.shift()?.();
    const measured = await readIntervalSnapshot(handle);
    expect(measured.panes[0]).toMatchObject({pendingParserBytes: 1, peakIdleMs: 500, callbackLatencyMs: {count: 0}});
    expect(completed).toBe(2);
  } finally {
    clock.mockRestore();
    globalThis.fourPaneMount = oldMount;
    if (previousFrameRequest) Object.defineProperty(globalThis, 'requestAnimationFrame', previousFrameRequest);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
});

test('instrument operations reject a missing typed handle clearly', async () => {
  const pane = {index: 0, host: paneLocator(z.custom<Element>(() => true).parse({}))};
  await expect(attach(null, pane)).rejects.toThrow('Missing four-pane instrument handle');
  await expect(readIntervalSnapshot(null)).rejects.toThrow('Missing four-pane instrument handle');
  await expect(drainInterval(null)).rejects.toThrow('Missing four-pane instrument handle');
});

test('pane sampling excludes off-screen terminals and returns explicit pane registrations', async () => {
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
  const host = hostWithTerminal(mountedTerm, 'test-terminal');
  Object.defineProperty(host, 'querySelector', {value: () => null, configurable: true});
  const active = paneLocator(host);
  const hiddenPane = z
    .custom<Locator>(
      (candidate) => z.object({boundingBox: z.function(), evaluate: z.function()}).safeParse(candidate).success
    )
    .parse({
      boundingBox: async () => ({x: -50}),
      evaluate: async () => {
        throw new Error('Off-screen terminal was queried');
      }
    });
  const page = fakePage([active, hiddenPane]);
  try {
    Object.defineProperty(globalThis, 'devicePixelRatio', {value: 1, configurable: true});
    expect(isOnScreen(null)).toBe(false);
    expect(isOnScreen({x: -1})).toBe(false);
    expect(isOnScreen({x: 0})).toBe(true);
    expect(await samplePanes(page)).toMatchObject([{cols: 2, rows: 1, lines: ['ok']}]);
    const registrations = await registerPaneTerminals(page);
    expect(registrations.map(({index}) => index)).toEqual([0]);
    expect(registrations[0]?.host).toBe(active);
  } finally {
    globalThis.fourPaneMount = oldMount;
    globalThis.fourPaneGeneration = oldReader;
    globalThis.fourPaneTerminalGenerations = oldGenerations;
    globalThis.nextFourPaneTerminalGeneration = oldGenerationCounter;
    if (oldDpr) Object.defineProperty(globalThis, 'devicePixelRatio', oldDpr);
    else Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  }
});
