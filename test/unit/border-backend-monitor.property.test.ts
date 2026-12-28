/** @file Generate renderer monitor mutations and verify append-only history. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {
  openBorderBackendMonitorInPage,
  type BorderBackend,
  type BorderBackendTransition
} from '../replay/border-backend-monitor';
import {setupHappyDom} from '../testUtils/happy-dom';

type MonitorAction =
  | 'add-dom'
  | 'remove-dom'
  | 'add-canvas'
  | 'remove-canvas'
  | 'lost'
  | 'restored'
  | 'frame'
  | 'close';
type ActiveMonitor = ReturnType<typeof openBorderBackendMonitorInPage>;
type MonitorState = {
  monitor: ActiveMonitor;
  wrapper: Element;
  canvas: HTMLCanvasElement | null;
  context: FakeWebGLContext;
  expected: BorderBackendTransition[];
  backend: BorderBackend | null;
  hasDomRows: boolean;
  isClosed: boolean;
  lastHistory: readonly BorderBackendTransition[];
};

const actions = fc.array(
  fc.constantFrom<MonitorAction>(
    'add-dom',
    'remove-dom',
    'add-canvas',
    'remove-canvas',
    'lost',
    'restored',
    'frame',
    'close'
  ),
  {minLength: 0, maxLength: 24}
);

class FakeWebGLContext {
  isLost = false;

  isContextLost() {
    return this.isLost;
  }
}

function installFakeWebGLConstructor(): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebGL2RenderingContext');
  Object.defineProperty(globalThis, 'WebGL2RenderingContext', {configurable: true, value: FakeWebGLContext});
  return () => {
    if (descriptor) Object.defineProperty(globalThis, 'WebGL2RenderingContext', descriptor);
    else Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
  };
}

function createMonitorState(): MonitorState {
  document.body.innerHTML = '<div class="term_wrapper"><div class="xterm-screen"><canvas></canvas></div></div>';
  const wrapper = document.querySelector('.term_wrapper');
  const canvas = wrapper?.querySelector('canvas') ?? null;
  if (!wrapper || !canvas) throw new Error('Missing initial renderer fixture');
  const context = new FakeWebGLContext();
  Object.defineProperty(wrapper, '__reactFiber$property-test', {
    configurable: true,
    value: {stateNode: {webglAddon: {_renderer: {_gl: context}}}}
  });
  return {
    monitor: openBorderBackendMonitorInPage(),
    wrapper,
    canvas,
    context,
    expected: [],
    backend: 'WebGL',
    hasDomRows: false,
    isClosed: false,
    lastHistory: []
  };
}

function expectedBackend(webgl: boolean, domRows: boolean, canvas: boolean): BorderBackend | null {
  if (webgl) return 'WebGL';
  if (domRows) return 'DOM';
  if (canvas) return 'Canvas';
  return null;
}

function appendBackendTransition(state: MonitorState): void {
  const next = expectedBackend(!state.context.isLost, state.hasDomRows, state.canvas !== null);
  if (state.backend !== next) state.expected.push({kind: 'backend', from: state.backend, to: next});
  state.backend = next;
}

function applyDomAction(action: MonitorAction, state: MonitorState): void {
  if (action === 'add-dom' && !state.hasDomRows) {
    const rows = document.createElement('div');
    rows.className = 'xterm-rows';
    state.wrapper.append(rows);
    state.hasDomRows = true;
  } else if (action === 'remove-dom' && state.hasDomRows) {
    state.wrapper.querySelector('.xterm-rows')?.remove();
    state.hasDomRows = false;
  }
}

function applyCanvasAction(action: MonitorAction, state: MonitorState): void {
  if (action === 'add-canvas' && !state.canvas) {
    let screen = state.wrapper.querySelector('.xterm-screen');
    if (!screen) {
      screen = document.createElement('div');
      screen.className = 'xterm-screen';
      state.wrapper.append(screen);
    }
    state.canvas = document.createElement('canvas');
    screen.append(state.canvas);
  } else if (action === 'remove-canvas' && state.canvas) {
    state.canvas.remove();
    state.canvas = null;
  }
}

function loseContext(state: MonitorState): void {
  if (state.context.isLost) return;
  state.context.isLost = true;
  state.canvas?.dispatchEvent(new globalThis.window.Event('webglcontextlost'));
  if (state.canvas) state.expected.push({kind: 'context-lost', backend: 'WebGL'});
}

function restoreContext(state: MonitorState): void {
  if (!state.context.isLost) return;
  state.context.isLost = false;
  state.canvas?.dispatchEvent(new globalThis.window.Event('webglcontextrestored'));
  if (state.canvas) state.expected.push({kind: 'context-restored', backend: 'WebGL'});
}

function applyContextAction(action: MonitorAction, state: MonitorState): void {
  if (action === 'lost') loseContext(state);
  if (action === 'restored') restoreContext(state);
}

function closeMonitor(state: MonitorState): void {
  appendBackendTransition(state);
  expect(state.monitor.close()).toEqual(state.expected);
  state.isClosed = true;
  state.lastHistory = state.expected;
}

function assertSnapshot(state: MonitorState): void {
  const current = state.monitor.transitions();
  expect([...current]).toEqual(state.expected);
  expect(JSON.stringify(current.slice(0, state.lastHistory.length))).toBe(JSON.stringify(state.lastHistory));
  state.lastHistory = current;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => globalThis.window.requestAnimationFrame(() => resolve()));
}

async function applyGeneratedAction(action: MonitorAction, state: MonitorState): Promise<void> {
  if (action === 'close') {
    closeMonitor(state);
    return;
  }
  applyDomAction(action, state);
  applyCanvasAction(action, state);
  applyContextAction(action, state);
  appendBackendTransition(state);
  await nextFrame();
  assertSnapshot(state);
}

async function exerciseSequence(sequence: readonly MonitorAction[]): Promise<void> {
  const state = createMonitorState();
  for (const action of sequence) {
    if (state.isClosed) {
      await nextFrame();
      expect(JSON.stringify(state.monitor.transitions())).toBe(JSON.stringify(state.lastHistory));
    } else {
      await applyGeneratedAction(action, state);
    }
  }
  closeMonitor(state);
  const history = state.monitor.close();
  expect(history).toEqual(state.expected);
  state.context.isLost = true;
  state.canvas?.dispatchEvent(new globalThis.window.Event('webglcontextlost'));
  const rows = document.createElement('div');
  rows.className = 'xterm-rows';
  state.wrapper.append(rows);
  await nextFrame();
  expect(state.monitor.transitions()).toEqual(history);
}

test('generated monitor events preserve transition history and detach on close', async () => {
  await fc.assert(
    fc.asyncProperty(actions, async (sequence) => {
      const cleanup = await setupHappyDom();
      const restoreConstructor = installFakeWebGLConstructor();
      try {
        await exerciseSequence(sequence);
      } finally {
        restoreConstructor();
        cleanup();
      }
    }),
    {numRuns: fastCheckRunCount(), seed: 408_401}
  );
});
