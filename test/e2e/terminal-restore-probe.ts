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
  terminal: CapturedTerminal;
  readCounter: () => number;
  recordFrame: (surface: HTMLElement) => void;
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

type MountedPane = {terminal: CapturedTerminal; presentation: CapturedPresentation};

// Each evaluation runs inside the renderer. Pass object handles across steps so
// that xterm and the presentation scheduler stay in the same JavaScript realm.
type MountedComponent = {term: CapturedTerminal; props: {output?: {presentation?: CapturedPresentation}}};

function findComponent(root: Element): MountedComponent {
  type Component = Partial<MountedComponent>;
  type Fiber = {stateNode?: Component; return?: Fiber | null};
  const descriptors = Object.getOwnPropertyDescriptors(root);
  const fiberKey = Object.keys(descriptors).find((key) => key.startsWith('__reactFiber$'));
  if (!fiberKey) throw new Error('Terminal wrapper has no React fiber.');

  // SAFETY: The React-owned key identifies the mounted host fibre.
  let node = descriptors[fiberKey].value as Fiber | undefined | null;
  for (let depth = 0; depth < 80 && node; depth += 1) {
    const component = node.stateNode;
    node = node.return;
    if (component?.term) {
      // SAFETY: The terminal above identifies the mounted component and its props.
      return component as MountedComponent;
    }
  }
  throw new Error('Mounted xterm instance was not found.');
}

function findMountedPane({term: terminal, props}: MountedComponent): MountedPane {
  const presentation = props.output?.presentation;
  if (!presentation?.schedule) throw new Error('Missing restore scheduler.');
  if (!terminal.element?.parentElement) throw new Error('Mounted xterm element was not found.');
  terminal.element.dataset.e2eRestoreTerminal = 'original';
  return {terminal, presentation};
}

function createCapture({terminal}: MountedPane): RestoreCapture {
  const readCounter = () => {
    const active = terminal.buffer.active;
    for (let index = active.length - 1; index >= 0; index -= 1) {
      const line = active.getLine(index)?.translateToString(true) ?? '';
      const match = /^COUNTER-(\d{6})$/.exec(line.trim());
      if (match) return Number(match[1]);
    }
    return -1;
  };

  const state: RestoreCapture = {
    expiryPending: false,
    stalled: false,
    release: null,
    samples: [],
    inputCount: 0,
    hasBeenInactive: false,
    syncSurface: null,
    terminal,
    readCounter,
    recordFrame(surface) {
      if (!surface.closest('.term_active') || surface.style.opacity === '0') {
        state.hasBeenInactive = true;
        return;
      }
      if (!state.hasBeenInactive) return;
      const counter = readCounter();
      if (counter >= 0) state.samples.push(counter);
    }
  };
  globalThis.__velocettyRestoreCapture = state;
  return state;
}

function installStall({presentation: adapter, terminal: capturedTerminal}: MountedPane, state: RestoreCapture) {
  // Hold only this pane's next restore expiry. A slow CI host must not turn
  // the no-sweep scenario into the separately tested timeout scenario.
  const schedule = adapter.schedule;
  adapter.schedule = () => {
    adapter.schedule = schedule;
    state.expiryPending = true;
    return () => {
      state.expiryPending = false;
    };
  };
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
}

function observeRender(state: RestoreCapture) {
  const capturedTerminal = state.terminal;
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
    if (!surface) state.hasBeenInactive = true;
    else if (surface.isConnected) state.recordFrame(surface);
  }
  state.syncSurface = syncSurface;
  capturedTerminal.onRender(syncSurface);
  syncSurface();
}

async function install(page: Page): Promise<void> {
  const wrapper = page.locator('.term_wrapper').first();
  const component = await wrapper.evaluateHandle(findComponent);
  const pane = await component.evaluateHandle(findMountedPane).finally(() => component.dispose());
  try {
    const state = await pane.evaluateHandle(createCapture);
    try {
      await pane.evaluate(installStall, state);
      await state.evaluate(observeRender);
    } finally {
      await state.dispose();
    }
  } finally {
    await pane.dispose();
  }
}

export const capture = {
  install,
  isExpiryPending: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.expiryPending === true),
  isStalled: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.stalled === true),
  isActive: (page) =>
    page.evaluate(() => {
      const state = globalThis.__velocettyRestoreCapture;
      state?.syncSurface?.();
      const surface = state?.terminal.element?.parentElement;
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
      return state?.terminal.element?.parentElement?.style.opacity ?? '';
    }),

  latestCounter: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.readCounter() ?? -1),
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
