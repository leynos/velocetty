/** @file Install the shared renderer-side observer for replay and restore tests. */
import type {Page} from 'playwright';

export interface CapturedTerminal {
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

async function install(page: Page, stall?: TerminalObserverStall): Promise<void> {
  const wrapper = page.locator('.term_wrapper').first();
  const fiber = await wrapper.evaluateHandle(findFiber);
  const component = await fiber.evaluateHandle(findComponent).finally(() => fiber.dispose());
  const pane = await component.evaluateHandle(findMountedPane).finally(() => component.dispose());
  try {
    const state = await pane.evaluateHandle(createCapture);
    try {
      if (stall) await pane.evaluate(stall, state);
      await state.evaluate(observeRender);
    } finally {
      await state.dispose();
    }
  } finally {
    await pane.dispose();
  }
}

/** Install renderer-side capture state without enabling the E2E parser stall. */
export function installTerminalObserver(page: Page, stall?: TerminalObserverStall) {
  return install(page, stall);
}
