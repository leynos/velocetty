/**
 * @file Install the shared renderer-side observer for replay and restore tests.
 * It resolves the mounted terminal and records parser progress with rendered
 * frame state for replay probe and terminal-restore helpers. An optional stall
 * callback lets a restore test add controlled parser or presentation delays.
 */
import type {JSHandle, Page} from 'playwright';

export interface CapturedTerminal {
  readonly cols: number;
  readonly rows: number;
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

export interface CapturedPresentation {
  schedule: (expire: () => void) => () => void;
}

export interface RestoreCapture {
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

export type MountedPane = {terminal: CapturedTerminal; presentation: CapturedPresentation};
type MountedComponent = {term: CapturedTerminal; props: {output?: {presentation?: CapturedPresentation}}};
type Fiber = {stateNode?: Partial<MountedComponent>; return?: Fiber | null};
export type TerminalObserverStall = (pane: MountedPane, state: RestoreCapture) => void;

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

function observeRender(state: RestoreCapture) {
  const terminal = state.terminal;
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
    const surface = terminal.element?.parentElement ?? null;
    observeSurface(surface);
    if (!surface) state.hasBeenInactive = true;
    return surface;
  }
  state.syncSurface = syncSurface;
  // Only a render can advance the sampled counter. Revealing an opaque
  // pane exposes the last rendered frame even if parsing has moved on.
  terminal.onRender(() => {
    rendered = state.readCounter();
    sampleFrame();
  });
  syncSurface();
}

/** Keep each renderer object alive only until the next handle is acquired. */
async function consumeHandle<T, R>(handle: JSHandle<T>, work: (value: JSHandle<T>) => Promise<R>) {
  try {
    return await work(handle);
  } finally {
    await handle.dispose();
  }
}

async function resolveComponent(page: Page, selector = '.term_wrapper') {
  const wrapper = page.locator(selector).first();
  const fiber = await wrapper.evaluateHandle(findFiber);
  return consumeHandle(fiber, (handle) => handle.evaluateHandle(findComponent));
}

async function resolvePane(page: Page) {
  const component = await resolveComponent(page);
  return consumeHandle(component, (handle) => handle.evaluateHandle(findMountedPane));
}

async function observePane(pane: JSHandle<MountedPane>, stall?: TerminalObserverStall) {
  const capture = await pane.evaluateHandle(createCapture);
  await consumeHandle(capture, async (state) => {
    if (stall) await pane.evaluate(stall, state);
    await state.evaluate(observeRender);
  });
}

/** Example: await installTerminalObserver(page) observes frames without a parser stall. */
export async function installTerminalObserver(page: Page, stall?: TerminalObserverStall) {
  const pane = await resolvePane(page);
  await consumeHandle(pane, (handle) => observePane(handle, stall));
}

/** Check a complete line above the active pane's viewport after a move. */
export async function hasScrollbackLine(page: Page, expected: string): Promise<boolean> {
  const component = await resolveComponent(page, '.term_active .term_wrapper');
  return consumeHandle(component, (handle) =>
    handle.evaluate(({term}, line) => {
      const {active} = term.buffer;
      for (let index = 0; index < active.baseY; index += 1) {
        if (active.getLine(index)?.translateToString(true) === line) return true;
      }
      return false;
    }, expected)
  );
}
