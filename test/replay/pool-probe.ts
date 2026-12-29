/** @file Inspect mounted terminal panes without allocating extra WebGL contexts. */
import type {Page} from 'playwright';
import {withMounted, type Mounted} from './pool-mounted';

export type PaneState = {
  uid: string;
  columns: number;
  rows: number;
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
  cooldownMs: number;
  retryPending: boolean;
};

function paneMetadata(page: Page) {
  return withMounted(
    page,
    (mounted) =>
      mounted.map((pane) => {
        const gl = pane.webglAddon?._renderer?._gl;
        let backend: PaneState['backend'] = 'dom';
        if (pane.webglAddon) backend = 'webgl';
        else if (pane.canvasAddon) backend = 'canvas';
        return {
          uid: pane.props.uid,
          columns: pane.term.cols,
          rows: pane.term.rows,
          cap: pane.props.webGLRendererMaxContexts,
          active: Boolean(pane.term.element?.closest('.term_active')),
          backend,
          hasContext: gl instanceof WebGL2RenderingContext && !gl.isContextLost(),
          visible: pane.isPaneVisible(),
          selection: pane.term.getSelection(),
          failureCount: pane.webglFailureCount,
          lastFailureAt: pane.webglLastFailureAt,
          observedAt: Date.now(),
          cooldownMs: pane.webglCooldownMs,
          retryPending: pane.webglRetryTimer !== null
        };
      }),
    null
  );
}

function paneRecords(page: Page) {
  return withMounted(
    page,
    (mounted) =>
      mounted.map((pane) => {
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
      }),
    null
  );
}

/** Example: panes(page) returns one state record per mounted terminal. */
export async function panes(page: Page): Promise<PaneState[]> {
  const [metadata, records] = await Promise.all([paneMetadata(page), paneRecords(page)]);
  const byUid = new Map(records.map((pane) => [pane.uid, pane.records]));
  return metadata.map((pane) => ({...pane, records: byUid.get(pane.uid) ?? []}));
}

/** For example, a newly mounted 14-row pane still awaiting a 15-row fit is not ready. */
export function hasFittedRows(page: Page, uid: string) {
  return withMounted(
    page,
    (mounted, wanted) => {
      const pane = mounted.find((item) => item.props.uid === wanted);
      if (!pane) throw new Error(`Pane not found: ${wanted}`);
      return pane.term.rows === pane.fitAddon.proposeDimensions()?.rows;
    },
    uid
  );
}

/** Example: selectRecord(page, uid) selects the pane's first logical PTY record. */
export function selectRecord(page: Page, uid: string) {
  return withMounted(page, selectMountedRecord, uid);
}

/** Example: a wrapped P123-1 record requires all six cells in the xterm selection. */
export function selectMountedRecord(mounted: Pick<Mounted, 'props' | 'term'>[], wanted: string | null) {
  const pane = mounted.find((item) => item.props.uid === wanted);
  if (!pane) throw new Error(`Pane not found: ${wanted}`);
  // Records contain only single-cell ASCII. The narrowest split can
  // wrap the PID and suffix across two or more physical buffer rows.
  const buffer = pane.term.buffer.active;
  let length = buffer.getLine(0)?.translateToString(true).length ?? 0;
  for (let row = 1; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line?.isWrapped) break;
    length += line.translateToString(true).length;
  }
  if (!length) throw new Error('Missing record to select');
  pane.term.select(0, 0, length);
  return pane.term.getSelection();
}

/** Example: loseContext(page, uid) simulates supported browser context loss. */
export function loseContext(page: Page, uid: string) {
  return withMounted(
    page,
    (mounted, wanted) => {
      const pane = mounted.find((item) => item.props.uid === wanted);
      const gl = pane?.webglAddon?._renderer?._gl;
      if (!(gl instanceof WebGL2RenderingContext)) throw new Error('No live WebGL2 context');
      const extension = gl.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('WEBGL_lose_context is unavailable');
      extension.loseContext();
    },
    uid
  );
}
