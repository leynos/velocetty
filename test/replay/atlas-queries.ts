/**
 * @file Read the mounted glyph probe without advancing the terminal or saving files.
 * atlasReader binds Playwright and a renderer-local event handle to the snapshot
 * queries. atlas.ts passes the measurements to atlas-evidence.ts and atlas-checks.ts.
 */
import type {Page} from 'playwright';
import {liveContexts} from './contexts';
import {digest} from './digest';
import {detectRenderer} from './filmstrip-queries';
import {expectedGlyphs} from './glyphs';
import type {Probe} from './launch';
import {atlasSelectors} from './atlas-selectors';
import {readAtlasEventSnapshot, type AtlasObservation} from './atlas-observer';

export type InactiveRendererPorts = Readonly<{
  liveContexts: () => Promise<number>;
  hasDomRows: () => Promise<boolean>;
}>;

/** Example: observe the original pane's fallback after the second split takes WebGL. */
export async function inactiveRenderer({liveContexts: readLiveContexts, hasDomRows}: InactiveRendererPorts) {
  if (await readLiveContexts()) return 'webgl';
  return (await hasDomRows()) ? 'dom' : 'canvas';
}

export function inactiveRendererPorts(page: Page): InactiveRendererPorts {
  return {
    liveContexts: () => liveContexts(page, 'inactive'),
    hasDomRows: async () => (await page.locator(atlasSelectors.inactiveRows).count()) > 0
  };
}

/** Example: readState(page, observer) reads the active buffer without issuing any terminal commands. */
export async function readState(page: Pick<Page, 'evaluate'>, observation: AtlasObservation) {
  const events = await readAtlasEventSnapshot(observation);
  return page.evaluate(
    ({lengths, events}) => {
      const {term} = globalThis.__baudProbe;
      const buffer = term.buffer.active;
      const lines = lengths.map((_, y) => buffer.getLine(y)?.translateToString(true) ?? '');
      const widths = lengths.map((length, y) =>
        Array.from({length}, (_, x) => buffer.getLine(y)?.getCell(x)?.getWidth() ?? -1)
      );
      return {
        cols: term.cols,
        rows: term.rows,
        lines,
        widths,
        cursor: [buffer.cursorX, buffer.cursorY],
        events,
        scale: devicePixelRatio
      };
    },
    {lengths: expectedGlyphs.widths.map((row) => row.length), events}
  );
}

/** Example: atlasReader(page, observation) follows the original terminal through a split. */
export function atlasReader(page: Page, observation: AtlasObservation) {
  return {
    state: () => readState(page, observation),
    image: (inactive: boolean) =>
      page
        .locator(inactive ? atlasSelectors.inactivePane : '.term_active .term_wrapper')
        .locator('.xterm-screen')
        .screenshot(),
    renderer: (inactive: boolean) => (inactive ? inactiveRenderer(inactiveRendererPorts(page)) : detectRenderer(page)),
    contexts: () => liveContexts(page)
  };
}

export type AtlasReader = ReturnType<typeof atlasReader>;

/** Example: snapshot(reader, true) measures the inactive pane and keeps its PNG in memory. */
export async function snapshot(reader: AtlasReader, inactive = false) {
  const state = await reader.state();
  const png = await reader.image(inactive);
  const actual = await reader.renderer(inactive);
  const contexts = await reader.contexts();
  return {png, state: {...state, actual, contexts, hash: digest(png)}};
}

export type AtlasState = Awaited<ReturnType<typeof snapshot>>['state'];

/** Example: readWorkingSets(app) samples process memory before any split or tab change. */
export function readWorkingSets(app: Pick<Probe['app'], 'evaluate'>) {
  return app.evaluate(({app}) => app.getAppMetrics().map(({type, memory}) => [type, memory.workingSetSize] as const));
}

/** Example: cropGlyphs(app, png) keeps the left 60 cells and full height, including END. */
export async function cropGlyphs(app: Pick<Probe['app'], 'evaluate'>, png: Buffer, cols: number) {
  const image = await app.evaluate(
    ({nativeImage}, {bytes, columns}) => {
      const screen = nativeImage.createFromBuffer(Buffer.from(bytes, 'base64'));
      const {width, height} = screen.getSize();
      // A different scrollbar can change the fitted column count by one. The
      // workload spans 44 cells and leaves the rest of the pane empty.
      const cropWidth = Math.min(width, Math.round(width / columns) * 60);
      return screen.crop({x: 0, y: 0, width: cropWidth, height}).toPNG().toString('base64');
    },
    {bytes: png.toString('base64'), columns: cols}
  );
  return Buffer.from(image, 'base64');
}
