/** @file Captures parser, input, and visible-frame state for terminal restore E2E cases. */
import type {Page} from 'playwright';

interface CapturedTerminal {
  element?: HTMLElement;
  parser: {registerOscHandler: (id: number, handler: () => Promise<boolean>) => {dispose: () => void}};
  buffer: {
    active: {
      length: number;
      getLine: (index: number) => {translateToString: (trimRight: boolean) => string} | undefined;
    };
  };
  onRender: (listener: () => void) => {dispose: () => void};
  onData: (listener: (data: string) => void) => {dispose: () => void};
}

interface CapturedPresentation {
  schedule: (expire: () => void) => () => void;
}

interface RestoreCapture {
  expiryPending: boolean;
  stalled: boolean;
  release: (() => void) | null;
  samples: number[];
  inputCount: number;
  hasBeenInactive: boolean;
  syncSurface: (() => void) | null;
  terminal: CapturedTerminal | null;
}

declare global {
  var __velocettyRestoreCapture: RestoreCapture | undefined;
}

interface RestoreProbe {
  install(page: Page): Promise<void>;
  isExpiryPending(page: Page): Promise<boolean>;
  isStalled(page: Page): Promise<boolean>;
  isActive(page: Page): Promise<boolean>;
  release(page: Page): Promise<void>;
  samples(page: Page): Promise<number[]>;
  inputCount(page: Page): Promise<number>;
  opacity(page: Page): Promise<string>;
  latestCounter(page: Page): Promise<number>;
  hasLine(page: Page, expected: 'RESTORE-END' | 'KEY-OK'): Promise<boolean>;
}

export const capture = {
  install: (page) =>
    page.evaluate(() => {
      type Fiber = {stateNode?: unknown; return?: Fiber | null};
      const root = document.querySelector('.term_wrapper');
      if (!root) throw new Error('Terminal wrapper was not mounted.');
      const fiberKey = Object.getOwnPropertyNames(root).find((key) => key.startsWith('__reactFiber$'));
      if (!fiberKey) throw new Error('Terminal wrapper has no React fiber.');
      let fiber: unknown = Object.getOwnPropertyDescriptor(root, fiberKey)?.value;
      let terminal: CapturedTerminal | undefined;
      let presentation: CapturedPresentation | undefined;
      for (let depth = 0; depth < 80 && fiber; depth += 1) {
        if (!(fiber instanceof Object)) break;
        // SAFETY: React fiber values expose a `return` and optional state node.
        const node = fiber as Fiber;
        const stateNode = node.stateNode;
        if (stateNode instanceof Object && 'term' in stateNode) {
          // SAFETY: The terminal component stores its xterm instance on the mounted state node.
          const candidate = stateNode.term as CapturedTerminal | undefined;
          if (candidate) {
            // SAFETY: This is the same mounted Term whose xterm was captured above.
            const component = stateNode as {props?: {output?: {presentation?: CapturedPresentation}}};
            presentation = component.props?.output?.presentation;
            terminal = candidate;
            break;
          }
        }
        fiber = node.return;
      }
      if (!terminal) throw new Error('Mounted xterm instance was not found.');
      const capturedTerminal = terminal;
      if (!capturedTerminal.element?.parentElement) throw new Error('Mounted xterm element was not found.');
      capturedTerminal.element.dataset.e2eRestoreTerminal = 'original';

      const state: RestoreCapture = {
        expiryPending: false,
        stalled: false,
        release: null,
        samples: [],
        inputCount: 0,
        hasBeenInactive: false,
        syncSurface: null,
        terminal: capturedTerminal
      };
      globalThis.__velocettyRestoreCapture = state;
      // Hold only this pane's next restore expiry. A slow CI host must not turn
      // the no-sweep scenario into the separately tested timeout scenario.
      if (!presentation?.schedule) throw new Error('Missing restore scheduler.');
      const adapter = presentation;
      const schedule = adapter.schedule;
      adapter.schedule = () => {
        adapter.schedule = schedule;
        state.expiryPending = true;
        return () => {
          state.expiryPending = false;
        };
      };
      const readCounter = () => {
        const active = capturedTerminal.buffer.active;
        for (let index = active.length - 1; index >= 0; index -= 1) {
          const line = active.getLine(index)?.translateToString(true) ?? '';
          const match = /^COUNTER-(\d{6})$/.exec(line.trim());
          if (match) return Number(match[1]);
        }
        return -1;
      };
      const recordVisibleCounter = (surface: HTMLElement | null) => {
        if (!surface) {
          state.hasBeenInactive = true;
          return;
        }
        const isActive = surface.closest('.term_active') !== null;
        if (!isActive) {
          state.hasBeenInactive = true;
          return;
        }
        if (surface.style.opacity === '0') {
          state.hasBeenInactive = true;
          return;
        }
        if (!state.hasBeenInactive) return;
        if (!surface.isConnected) return;
        const counter = readCounter();
        if (counter >= 0) state.samples.push(counter);
      };
      let observedSurface: HTMLElement | null = null;
      let observer: MutationObserver | undefined;
      const observeSurface = (surface: HTMLElement | null) => {
        if (surface === observedSurface) return;
        observer?.disconnect();
        observedSurface = surface;
        if (!surface) return;
        observer = new MutationObserver(syncSurface);
        observer.observe(surface, {attributes: true, attributeFilter: ['style']});
      };
      function syncSurface() {
        const surface = capturedTerminal.element?.parentElement ?? null;
        observeSurface(surface);
        recordVisibleCounter(surface);
      }
      state.syncSurface = syncSurface;
      capturedTerminal.onRender(syncSurface);
      syncSurface();
      capturedTerminal.onData(() => {
        state.inputCount += 1;
      });
      capturedTerminal.parser.registerOscHandler(
        316,
        () =>
          new Promise<boolean>((resolve) => {
            state.stalled = true;
            state.release = () => resolve(true);
          })
      );
    }),
  isExpiryPending: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.expiryPending === true),
  isStalled: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.stalled === true),
  isActive: (page) =>
    page.evaluate(() => {
      const state = globalThis.__velocettyRestoreCapture;
      state?.syncSurface?.();
      const surface = state?.terminal?.element?.parentElement;
      return surface ? surface.closest('.term_active') !== null : false;
    }),
  release: (page) =>
    page.evaluate(() => {
      globalThis.__velocettyRestoreCapture?.release?.();
    }),
  samples: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.samples ?? []),
  inputCount: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.inputCount ?? 0),
  opacity: (page) =>
    page.evaluate(() => {
      const state = globalThis.__velocettyRestoreCapture;
      state?.syncSurface?.();
      return state?.terminal?.element?.parentElement?.style.opacity ?? '';
    }),
  latestCounter: (page) =>
    page.evaluate(() => {
      const terminal = globalThis.__velocettyRestoreCapture?.terminal;
      const active = terminal?.buffer.active;
      if (!active) return -1;
      for (let index = active.length - 1; index >= 0; index -= 1) {
        const line = active.getLine(index)?.translateToString(true) ?? '';
        const match = /^COUNTER-(\d{6})$/.exec(line.trim());
        if (match) return Number(match[1]);
      }
      return -1;
    }),
  hasLine: (page, expected) =>
    page.evaluate((sentinel) => {
      const terminal = globalThis.__velocettyRestoreCapture?.terminal;
      const active = terminal?.buffer.active;
      if (!active) return false;
      for (let index = active.length - 1; index >= 0; index -= 1) {
        if (active.getLine(index)?.translateToString(true).trim() === sentinel) return true;
      }
      return false;
    }, expected)
} satisfies RestoreProbe;

export const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
};
