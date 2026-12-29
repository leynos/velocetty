/**
 * @file Read pane geometry, ownership, ordered output and selection without writing.
 * Use pool-mounted.ts to inspect the existing terminals and their live contexts.
 * context-pool.ts supplies these observations to pool-recorder.ts so each checkpoint
 * can be compared with the original PTY owners even after a resize.
 */
import type {Acquisition} from './pool-acquisition';
import {clock} from '../../lib/utils/clock';
import type {Page} from 'playwright';
import {withMounted, type Mounted} from './pool-mounted';

export type PaneState = {
  uid: string;
  columns: number;
  rows: number;
  proposed: {cols: number; rows: number} | null;
  cap: number;
  active: boolean;
  backend: 'webgl' | 'canvas' | 'dom';
  hasContext: boolean;
  visible: boolean;
  records: string[];
  selection: string;
  failureCount: number;
  lastFailureAt: number;
  observedAt: number;
  acquisition?: Acquisition | null;
  cooldownMs: number;
  retryPending: boolean;
};

function paneMetadata(page: Page) {
  return withMounted(
    page,
    (mounted) =>
      mounted.map((pane) => {
        const gl = pane.webglAddon?._renderer?._gl;

        return {
          uid: pane.props.uid,
          columns: pane.term.cols,
          rows: pane.term.rows,
          proposed: pane.fitAddon.proposeDimensions() ?? null,
          cap: pane.props.webGLRendererMaxContexts,
          active: Boolean(pane.term.element?.closest('.term_active')),
          webgl: Boolean(pane.webglAddon),
          canvas: Boolean(pane.canvasAddon),
          hasContext: gl !== undefined && gl instanceof WebGL2RenderingContext && !gl.isContextLost(),
          visible: pane.isPaneVisible(),
          selection: pane.term.getSelection(),
          failureCount: pane.webglFailureCount,
          lastFailureAt: pane.webglLastFailureAt,
          cooldownMs: pane.webglCooldownMs,
          retryPending: pane.webglRetryTimer !== null
        };
      }),
    {}
  );
}

function renderer(webgl: boolean, canvas: boolean): PaneState['backend'] {
  if (webgl) return 'webgl';
  return canvas ? 'canvas' : 'dom';
}

/** For example, join the two physical rows P123 and -1 into the owner record P123-1. */
export function readMountedRecords(mounted: Pick<Mounted, 'props' | 'term'>[]) {
  return mounted.map((pane) => {
    const buffer = pane.term.buffer.active;
    const logical: string[] = [];
    for (let row = 0; row < buffer.length; row += 1) {
      const line = buffer.getLine(row);
      if (!line) throw new Error('Terminal buffer line missing');
      const text = line.translateToString(true);
      if (line.isWrapped && logical.length > 0) logical[logical.length - 1] += text;
      else logical.push(text);
    }
    return {uid: pane.props.uid, records: logical.filter((line) => line.startsWith('P'))};
  });
}

/** Example: panes(page) returns one state record per mounted terminal. */
export async function panes(page: Page, browserNow = clock.now): Promise<PaneState[]> {
  // Sample the renderer's epoch clock before inspection so IPC cannot inflate elapsed time.
  const observedAt = await page.evaluate(browserNow);
  const [metadata, records] = await Promise.all([paneMetadata(page), withMounted(page, readMountedRecords)]);
  const byUid = new Map(records.map((pane) => [pane.uid, pane.records]));
  return metadata.map(({webgl, canvas, ...pane}) => ({
    ...pane,
    backend: renderer(webgl, canvas),
    observedAt,
    records: byUid.get(pane.uid) ?? []
  }));
}

/** For example, a newly mounted 14-row pane still awaiting a 15-row fit is not ready. */
export function hasFittedRows(page: Page, uid: string) {
  return withMounted(
    page,
    (mounted, wanted) => {
      const pane = mounted.find((item) => item.props.uid === wanted.uid);
      if (!pane) throw new Error(`Pane not found: ${wanted.uid}`);
      return pane.term.rows === pane.fitAddon.proposeDimensions()?.rows;
    },
    {uid}
  );
}
