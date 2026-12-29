/**
 * @file Scope private terminal access to the lifetime of a Playwright handle.
 * Mounted describes the React component and xterm fields used by pool-probe.ts and
 * pool-commands.ts. Pool exposes the membership check shared by pool-cleanup.ts
 * and pool-recency.ts so both can compare slots with attached renderers.
 */
import type {Page} from 'playwright';

export type Pool = {has: (uid: string) => boolean; maxContexts: number; size: number};
export type Mounted = {
  componentWillUnmount(): void;
  ensureWebGLRenderer(pool: Pool, intent?: 'request' | 'retry'): void;
  retryWebGLRenderer?(pool: Pool): void;
  syncRendererForVisibility(): void;
  detachWebGLRenderer(): void;
  props: {uid: string; webGLRendererMaxContexts: number};
  term: {
    element?: HTMLElement;
    cols: number;
    rows: number;
    buffer: {
      active: {
        length: number;
        getLine: (row: number) => {isWrapped: boolean; translateToString: (trim: boolean) => string} | undefined;
      };
    };
    getSelection: () => string;
    select: (column: number, row: number, length: number) => void;
  };
  fitAddon: {proposeDimensions: () => {rows: number; cols: number} | undefined};
  webglAddon: {_renderer?: {_gl?: WebGL2RenderingContext}} | null;
  canvasAddon: object | null;
  webglFailureCount: number;
  webglLastFailureAt: number;
  webglCooldownMs: number;
  webglRetryTimer: number | null;
  webglRetryState?: {pending: boolean};
  isPaneVisible: () => boolean;
  canUseWebGLRenderer: () => boolean;
};
type Fiber = {stateNode?: Partial<Mounted>; return?: Fiber | null};

/** For example, retain a handle to the current pane instances before a tab closes. */
export function readMounted() {
  return [...document.querySelectorAll('.term_wrapper')].map((element) => {
    const key = Object.getOwnPropertyNames(element).find((name) => name.startsWith('__reactFiber$'));
    // SAFETY: React owns this property and the terminal is checked below.
    let fibre: Fiber | null | undefined = (element as Element & Record<string, Fiber | undefined>)[key ?? ''];
    while (!fibre?.stateNode?.term) {
      if (!fibre) throw new Error('Mounted terminal fibre missing');
      fibre = fibre.return;
    }
    // SAFETY: The terminal field above identifies the mounted component.
    return fibre.stateNode as Mounted;
  });
}

export type SelectionTarget = {uid: string; length: number};
export type MountedTarget = Partial<SelectionTarget>;

/** Example: withMounted(page, panes => panes.length) counts mounted terminals. */
export async function withMounted<T>(
  page: Page,
  inspect: (panes: Mounted[], argument: MountedTarget) => T,
  argument: MountedTarget = {}
): Promise<T> {
  const handle = await page.evaluateHandle(readMounted);
  try {
    return await handle.evaluate(inspect, argument);
  } finally {
    await handle.dispose();
  }
}
