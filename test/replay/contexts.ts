/**
 * @file Count already existing WebGL contexts without creating a new one.
 * pressure.ts uses mounted canvases to check the pool cap even when main-process
 * telemetry lags.
 */
import type {Page} from 'playwright';

type Mounted = {webglAddon?: {_renderer?: {_gl?: WebGL2RenderingContext}}};
type Fiber = {stateNode?: Mounted; return?: Fiber};

const selectors = {
  inactive: '.term_fit:not(.term_active) > .term_wrapper',
  active: '.term_active .term_wrapper',
  all: '.term_wrapper'
};

/** Example: liveContexts(page) measures actual live pane renderers, excluding the atlas. */
export function liveContexts(page: Page, scope: keyof typeof selectors = 'all') {
  return page.evaluate((selector) => {
    const contexts = new Set<WebGL2RenderingContext>();
    function collect(element: Element) {
      const key = Object.getOwnPropertyNames(element).find((name) => name.startsWith('__reactFiber$'));
      if (!key) throw new Error('No terminal fibre');
      // SAFETY: The React-owned property identifies a fibre. All private
      // renderer fields are optional and the context has an explicit brand check.
      let fiber = (element as Element & Record<string, Fiber | undefined>)[key];
      while (fiber) {
        const gl = fiber.stateNode?.webglAddon?._renderer?._gl;
        if (gl instanceof WebGL2RenderingContext) contexts.add(gl);
        fiber = fiber.return;
      }
    }
    document.querySelectorAll(selector).forEach((element) => collect(element));
    return [...contexts].filter((gl) => !gl.isContextLost()).length;
  }, selectors[scope]);
}
