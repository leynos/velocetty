/** @file Exercise the browser-side renderer monitor with real DOM events and mutations. */
import {expect, test} from 'bun:test';
import {setupHappyDom} from '../testUtils/happy-dom';
import {type BorderBackendTransition, openBorderBackendMonitorInPage} from '../replay/border-backend-monitor';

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

function waitForFrame(): Promise<void> {
  return new Promise((resolve) => globalThis.window.requestAnimationFrame(() => resolve()));
}

test('the live monitor prefers WebGL over DOM over Canvas and detaches on close', async () => {
  const cleanup = await setupHappyDom();
  const restoreConstructor = installFakeWebGLConstructor();
  try {
    document.body.innerHTML =
      '<div class="term_wrapper"><div class="xterm-rows"></div><div class="xterm-screen"><canvas></canvas></div></div>';
    const canvas = document.querySelector('canvas');
    const wrapper = document.querySelector('.term_wrapper');
    if (!canvas || !wrapper) throw new Error('Missing fixture renderer');
    const context = new FakeWebGLContext();
    Object.defineProperty(wrapper, '__reactFiber$monitor-test', {
      configurable: true,
      value: {stateNode: {webglAddon: {_renderer: {_gl: context}}}}
    });
    const monitor = openBorderBackendMonitorInPage();
    try {
      expect(monitor.backend).toBe('WebGL');
      context.isLost = true;
      canvas.dispatchEvent(new globalThis.window.Event('webglcontextlost'));
      await waitForFrame();
      const afterLoss: BorderBackendTransition[] = [
        {kind: 'context-lost', backend: 'WebGL'},
        {kind: 'backend', from: 'WebGL', to: 'DOM'}
      ];
      expect(monitor.transitions()).toEqual(afterLoss);

      document.querySelector('.xterm-rows')?.remove();
      await waitForFrame();
      const afterDomRemoval: BorderBackendTransition[] = [...afterLoss, {kind: 'backend', from: 'DOM', to: 'Canvas'}];
      expect(monitor.transitions()).toEqual(afterDomRemoval);

      context.isLost = false;
      canvas.dispatchEvent(new globalThis.window.Event('webglcontextrestored'));
      await waitForFrame();
      const history: BorderBackendTransition[] = [
        ...afterDomRemoval,
        {kind: 'context-restored', backend: 'WebGL'},
        {kind: 'backend', from: 'Canvas', to: 'WebGL'}
      ];
      expect(monitor.transitions()).toEqual(history);
      expect(monitor.close()).toEqual(history);
      context.isLost = true;
      canvas.dispatchEvent(new globalThis.window.Event('webglcontextlost'));
      const rows = document.createElement('div');
      rows.className = 'xterm-rows';
      wrapper.append(rows);
      await waitForFrame();
      expect(monitor.transitions()).toEqual(history);
    } finally {
      monitor.close();
    }
  } finally {
    restoreConstructor();
    cleanup();
  }
});
