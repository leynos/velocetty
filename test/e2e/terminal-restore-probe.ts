/** @file Captures parser, input, and visible-frame state for terminal restore E2E cases. */
import type {Page} from 'playwright';

interface CapturedTerminal {
  element?: HTMLElement;
  parser: {registerOscHandler: (id: number, handler: () => Promise<boolean>) => {dispose: () => void}};
  buffer: {
    active: {
      baseY: number;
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
  syncSurface: () => void;
  terminal: CapturedTerminal;
  readCounter: () => number;
  recordFrame: (surface: HTMLElement, counter: number) => void;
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

type Fiber = {stateNode?: Partial<MountedComponent>; return?: Fiber | null};

function findFiber(root: Element): Fiber {
  const descriptors = Object.getOwnPropertyDescriptors(root);
  const fiberKey = Object.keys(descriptors).find((key) => key.startsWith('__reactFiber$'));
  if (!fiberKey) throw new Error('Terminal wrapper has no React fiber.');

  // SAFETY: The React-owned key identifies the mounted host fibre.
  return descriptors[fiberKey].value as Fiber;
}

function findComponent(root: Fiber): MountedComponent {
  let node: Fiber | undefined | null = root;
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
    syncSurface() {},
    terminal,
    readCounter,
    recordFrame(surface, counter) {
      if (!surface.closest('.term_active') || surface.style.opacity === '0') {
        state.hasBeenInactive = true;
        return;
      }
      if (!state.hasBeenInactive) return;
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
  let rendered = -1;
  function sampleFrame() {
    const surface = syncSurface();
    if (surface?.isConnected) state.recordFrame(surface, rendered);
  }
  const observeSurface = (surface: HTMLElement | null) => {
    if (surface === observedSurface) return;
    observer?.disconnect();
    observedSurface = surface;
    if (!surface) return;
    observer = new MutationObserver(sampleFrame);
    observer.observe(surface, {attributes: true, attributeFilter: ['style']});
  };
  function syncSurface() {
    const surface = capturedTerminal.element?.parentElement ?? null;
    observeSurface(surface);
    if (!surface) state.hasBeenInactive = true;
    return surface;
  }
  state.syncSurface = syncSurface;
  // Only a render can advance the sampled counter. Revealing an opaque
  // pane exposes the last rendered frame even if parsing has moved on.
  capturedTerminal.onRender(() => {
    rendered = state.readCounter();
    sampleFrame();
  });
  syncSurface();
}

async function install(page: Page): Promise<void> {
  const wrapper = page.locator('.term_wrapper').first();
  const fiber = await wrapper.evaluateHandle(findFiber);
  const component = await fiber.evaluateHandle(findComponent).finally(() => fiber.dispose());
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

// Installation and every query run in the same page. Treat a reload as
// a missing probe immediately, so it cannot masquerade as an empty sample.
async function readState(page: Page) {
  return page.evaluate(() => {
    const state = globalThis.__velocettyRestoreCapture;
    if (!state) throw new Error('Restore probe is not installed.');
    state.syncSurface();
    const surface = state.terminal.element?.parentElement;
    return {
      expiryPending: state.expiryPending,
      stalled: state.stalled,
      active: Boolean(surface?.closest('.term_active')),
      opacity: surface?.style.opacity ?? '',
      inputCount: state.inputCount
    };
  });
}

function hasSentinel(sentinel: string): boolean {
  const state = globalThis.__velocettyRestoreCapture;
  if (!state) throw new Error('Restore probe is not installed.');
  const active = state.terminal.buffer.active;
  for (let index = active.length - 1; index >= 0; index -= 1) {
    if (active.getLine(index)?.translateToString(true).trim() === sentinel) return true;
  }
  return false;
}

export const capture = {
  install,
  isExpiryPending: async (page) => {
    const {expiryPending} = await readState(page);
    return expiryPending;
  },
  isStalled: async (page) => {
    const {stalled} = await readState(page);
    return stalled;
  },
  isActive: async (page) => {
    const {active} = await readState(page);
    return active;
  },
  release: (page) =>
    page.evaluate(() => {
      const release = globalThis.__velocettyRestoreCapture?.release;
      if (!release) throw new Error('No parser stall to release.');
      release();
    }),
  samples: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.samples ?? []),
  inputCount: async (page) => {
    const {inputCount} = await readState(page);
    return inputCount;
  },
  opacity: async (page) => {
    const {opacity} = await readState(page);
    return opacity;
  },
  latestCounter: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.readCounter() ?? -1),
  hasLine: (page, expected) => page.evaluate(hasSentinel, expected)
} satisfies RestoreProbe;

export const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
};

/** Check a complete line above the live viewport, for example after a pane move. */
export async function hasScrollbackLine(page: Page, expected: string): Promise<boolean> {
  const fiber = await page.locator('.term_active .term_wrapper').evaluateHandle(findFiber);
  const component = await fiber.evaluateHandle(findComponent).finally(() => fiber.dispose());
  try {
    return await component.evaluate(({term}, line) => {
      const {active} = term.buffer;
      for (let index = 0; index < active.baseY; index += 1) {
        if (active.getLine(index)?.translateToString(true) === line) return true;
      }
      return false;
    }, expected);
  } finally {
    await component.dispose();
  }
}
