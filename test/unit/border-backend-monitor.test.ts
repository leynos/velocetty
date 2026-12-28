/** @file Exercise the browser-side renderer monitor with real DOM events and mutations. */
import {expect, test} from 'bun:test';
import {setupHappyDom} from '../testUtils/happy-dom';
import {type BorderBackendTransition, openBorderBackendMonitorInPage} from '../replay/border-backend-monitor';

test('closing the renderer monitor keeps loss, recovery and backend history and detaches listeners', async () => {
  const cleanup = await setupHappyDom();
  try {
    document.body.innerHTML = '<div class="term_wrapper"><div class="xterm-screen"><canvas></canvas></div></div>';
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Missing fixture canvas');
    const signal = () => {
      canvas.dispatchEvent(new globalThis.window.Event('webglcontextlost'));
      canvas.dispatchEvent(new globalThis.window.Event('webglcontextrestored'));
    };
    const monitor = openBorderBackendMonitorInPage();
    try {
      expect(monitor.backend).toBe('Canvas');
      signal();
      const events: BorderBackendTransition[] = [
        {kind: 'context-lost', backend: 'WebGL'},
        {kind: 'context-restored', backend: 'WebGL'}
      ];
      expect(monitor.transitions()).toEqual(events);
      const rows = document.createElement('div');
      rows.className = 'xterm-rows';
      document.body.append(rows);
      await new Promise<void>((resolve) => globalThis.window.requestAnimationFrame(() => resolve()));
      const history: BorderBackendTransition[] = [...events, {kind: 'backend', from: 'Canvas', to: 'DOM'}];
      expect(monitor.transitions()).toEqual(history);
      expect(monitor.close()).toEqual(history);
      signal();
      expect(monitor.transitions()).toEqual(history);
    } finally {
      monitor.close();
    }
  } finally {
    cleanup();
  }
});
