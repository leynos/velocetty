/**
 * @file Count already existing WebGL contexts without creating a new one.
 * pressure.ts uses mounted canvases to check the pool cap even when main-process
 * telemetry lags.
 */
import type {Page} from 'playwright';

type Mounted = {webglAddon?: {_renderer?: {_gl?: WebGL2RenderingContext}}};
type Fiber = {stateNode?: Mounted; return?: Fiber};

/** Example: liveContexts(page) measures actual live pane renderers, excluding the atlas. */
export function liveContexts(page: Page) {
  return page.evaluate(() => {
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
    document.querySelectorAll('.term_wrapper').forEach((element) => collect(element));
    return [...contexts].filter((gl) => !gl.isContextLost()).length;
  });
}
