/**
 * @file Observe renderer identity for the full delayed-wrap run.
 * A WebGL context can disappear and recover between parser checkpoints, so
 * event and DOM observers retain transitions until the runner closes the pass.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';

export type BorderBackend = 'WebGL' | 'DOM' | 'Canvas';
export type BorderBackendTransition =
  | Readonly<{kind: 'backend'; from: BorderBackend | null; to: BorderBackend | null}>
  | Readonly<{kind: 'context-lost'; backend: 'WebGL'}>
  | Readonly<{kind: 'context-restored'; backend: 'WebGL'}>;

export type BorderBackendMonitor = Readonly<{
  backend: BorderBackend;
  transitions: () => Promise<readonly BorderBackendTransition[]>;
  close: () => Promise<readonly BorderBackendTransition[]>;
}>;

type PageMonitor = {
  backend: string;
  transitions: () => BorderBackendTransition[];
  close: () => BorderBackendTransition[];
};

/** Example: openBorderBackendMonitorInPage().close() returns the final transition history. */
export function openBorderBackendMonitorInPage(): PageMonitor {
  type Fiber = {stateNode?: {webglAddon?: {_renderer?: {_gl?: WebGL2RenderingContext}}}; return?: Fiber};
  const transitions: BorderBackendTransition[] = [];
  let currentBackend = readBackend();
  if (!currentBackend) throw new Error('No terminal renderer mounted');

  function hasLiveWebGLContext(element: Element): boolean {
    const fiberKey = Object.getOwnPropertyNames(element).find((name) => name.startsWith('__reactFiber$'));
    if (!fiberKey) return false;
    // SAFETY: React's fibre points to the mounted xterm addon and its live GL context.
    let fiber = (element as Element & Record<string, Fiber | undefined>)[fiberKey];
    while (fiber) {
      const gl = fiber.stateNode?.webglAddon?._renderer?._gl;
      if (gl instanceof WebGL2RenderingContext && !gl.isContextLost()) return true;
      fiber = fiber.return;
    }
    return false;
  }

  // Playwright serializes this page function without its module scope.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- Keep the pure classifier inside the serialized page function.
  function classifyBackend({
    webgl,
    domRows,
    canvas
  }: {
    webgl: boolean;
    domRows: boolean;
    canvas: boolean;
  }): BorderBackend | null {
    if (webgl) return 'WebGL';
    if (domRows) return 'DOM';
    if (canvas) return 'Canvas';
    return null;
  }

  function readBackend(): BorderBackend | null {
    return classifyBackend({
      webgl: [...document.querySelectorAll('.term_wrapper')].some((element) => hasLiveWebGLContext(element)),
      domRows: document.querySelector('.xterm-rows') !== null,
      canvas: document.querySelector('.xterm-screen canvas') !== null
    });
  }

  function recordBackend() {
    const nextBackend = readBackend();
    if (nextBackend !== currentBackend) {
      transitions.push({kind: 'backend', from: currentBackend, to: nextBackend});
      currentBackend = nextBackend;
    }
  }

  function onContextLost(event: Event) {
    if (event.target instanceof globalThis.window.HTMLCanvasElement && event.target.closest('.term_wrapper') !== null) {
      transitions.push({kind: 'context-lost', backend: 'WebGL'});
    }
    recordBackend();
  }

  function onContextRestored(event: Event) {
    if (event.target instanceof globalThis.window.HTMLCanvasElement && event.target.closest('.term_wrapper') !== null) {
      transitions.push({kind: 'context-restored', backend: 'WebGL'});
    }
    recordBackend();
  }

  let isClosed = false;
  let frame = 0;
  const observer = new globalThis.window.MutationObserver(recordBackend);
  observer.observe(document.documentElement, {childList: true, subtree: true});
  document.addEventListener('webglcontextlost', onContextLost, true);
  document.addEventListener('webglcontextrestored', onContextRestored, true);

  function sampleFrame() {
    if (isClosed) return;
    recordBackend();
    frame = globalThis.window.requestAnimationFrame(sampleFrame);
  }
  frame = globalThis.window.requestAnimationFrame(sampleFrame);

  return {
    backend: currentBackend,
    transitions: () => [...transitions],
    close: () => {
      if (isClosed) return [...transitions];
      isClosed = true;
      globalThis.window.cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('webglcontextlost', onContextLost, true);
      document.removeEventListener('webglcontextrestored', onContextRestored, true);
      recordBackend();
      return [...transitions];
    }
  };
}

function isBorderBackend(value: string): value is BorderBackend {
  return value === 'WebGL' || value === 'DOM' || value === 'Canvas';
}

/** Example: a WebGL loss and recovery both remain visible after the pass closes. */
export async function openBorderBackendMonitor(page: Page): Promise<BorderBackendMonitor> {
  const handle = await page.evaluateHandle(openBorderBackendMonitorInPage);
  try {
    const backend = await handle.evaluate((monitor) => monitor.backend);
    assert.ok(isBorderBackend(backend), 'No terminal renderer mounted');
    return {
      backend,
      transitions: () => handle.evaluate((monitor) => monitor.transitions()),
      close: async () => {
        try {
          return await handle.evaluate((monitor) => monitor.close());
        } finally {
          await handle.dispose();
        }
      }
    };
  } catch (error) {
    await handle.dispose();
    throw error;
  }
}
