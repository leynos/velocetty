/** @file Observe the synthetic pane's existing drawing surfaces and compositor evidence. */
import type {Readable} from 'node:stream';
import type {ElectronApplication, Page} from 'playwright';
import {drawingBuffers} from '../contexts';

type Evidence = {attached: boolean; scales: Set<number>; protocols: Set<string>};

/** Example: retainProtocol records the integer in wl_output@2.scale(2), never a window title. */
export function retainProtocol(result: Evidence, line: string) {
  if (/wl_surface[@#]\d+\.attach\(wl_buffer/.test(line)) result.attached = true;
  const scale = /(?:wl_output[@#]\d+\.scale|wl_surface[@#]\d+\.set_buffer_scale)\((\d+)\)/.exec(line);
  if (scale) result.scales.add(Number(scale[1]));
  const protocol = /"(wl_output|wl_compositor|wp_fractional_scale_manager_v1|wp_viewporter|xdg_wm_base)", (\d+)/.exec(
    line
  );
  if (protocol) result.protocols.add(`${protocol[1]} v${protocol[2]}`);
}

/** Example: subscribe to Electron stderr before the first window and dispose after capture. */
export function observeWayland(stream: Readable | null) {
  const result = {attached: false, scales: new Set<number>(), protocols: new Set<string>()};
  let tail = '';
  const onChunk = (chunk: Buffer) => {
    const lines = (tail + chunk.toString()).split('\n');
    tail = (lines.pop() ?? '').slice(-1024);
    for (const line of lines) retainProtocol(result, line);
  };
  stream?.on('data', onChunk);
  return {
    read: () => ({attached: result.attached, scales: [...result.scales], protocols: [...result.protocols]}),
    dispose: () => {
      stream?.off('data', onChunk);
    }
  };
}

type Lookup = (id: number) => Promise<string>;
type Ownership = {kind: 'owned' | 'foreign'} | {kind: 'unavailable'; cause: unknown};

/** Example: a failed xprop lookup cannot prove that the application uses Wayland. */
export async function xOwnership(id: number, pid: number, lookup: Lookup): Promise<Ownership> {
  // A null native handle supplies no XID to query on native Wayland.
  if (!id) return {kind: 'foreign'};
  try {
    const result = await lookup(id);
    const owner = /^_NET_WM_PID\(CARDINAL\) = (\d+)$/.exec(result.trim());
    if (!owner) throw new Error('Missing X11 owner property');
    return {kind: Number(owner[1]) === pid ? 'owned' : 'foreign'};
  } catch (error) {
    return {kind: 'unavailable', cause: error};
  }
}

/** Example: conflicting positive evidence from both compositors is unconfirmed. */
export function backendFor(ownership: Ownership['kind'], attached: boolean) {
  if (ownership === 'unavailable' || (ownership === 'owned') === attached) return 'unconfirmed';
  return attached ? 'wayland' : 'x11';
}

/** Example: two observed buffers do not uniquely identify a single pane's renderer. */
export function rendererFor(buffers: number, textLayer: boolean) {
  if (buffers === 1) return 'webgl';
  return buffers === 0 && textLayer ? 'canvas' : 'unconfirmed';
}

/** Example: inspectWindow(app, protocol, lookup) checks an XID against the application PID. */
export async function inspectWindow(
  app: ElectronApplication,
  protocol: ReturnType<typeof observeWayland>,
  lookup: Lookup
) {
  const {handle, pid, ...info} = await app.evaluate(({app: electron, BrowserWindow, screen}) => {
    const window = BrowserWindow.getAllWindows()[0];
    const display = screen.getDisplayMatching(window.getBounds());
    const handle = window.getNativeWindowHandle();
    return {
      handle: handle.length >= 4 ? handle.readUInt32LE(0) : 0,
      pid: process.pid,
      versions: {electron: process.versions.electron, chromium: process.versions.chrome},
      packaged: electron.isPackaged,
      scaleFactor: display.scaleFactor,
      displaySize: display.size,
      contentSize: window.getContentSize(),
      zoom: window.webContents.getZoomFactor(),
      gpu: electron.getGPUFeatureStatus()
    };
  });
  const ownership = await xOwnership(handle, pid, lookup);
  const wayland = protocol.read();
  const backend = backendFor(ownership.kind, wayland.attached);
  const x11 = ownership.kind === 'unavailable' ? null : ownership.kind === 'owned';
  return {...info, backend, x11, wayland};
}

/** Example: inspectPane(page) measures existing 2D and WebGL layers without allocating a context. */
export async function inspectPane(page: Page) {
  const buffers = await drawingBuffers(page);
  const metrics = await page.evaluate(() => {
    const screen = document.querySelector('.xterm-screen');
    if (!screen) throw new Error('Missing terminal viewport');
    const {term} = globalThis.__baudProbe;
    const bounds = screen.getBoundingClientRect();
    const canvases = Array.from(screen.querySelectorAll('canvas'), (layer) => {
      const {width, height} = layer.getBoundingClientRect();
      return {
        layer: layer.className,
        css: {width, height},
        backing: {width: layer.width, height: layer.height}
      };
    });
    return {
      dpr: devicePixelRatio,
      logical: {width: innerWidth, height: innerHeight},
      terminal: bounds.toJSON(),
      cssCell: {width: bounds.width / term.cols, height: bounds.height / term.rows},
      font: {family: term.options.fontFamily, size: term.options.fontSize},
      canvases
    };
  });
  const canvas = metrics.canvases.some((item) => item.layer === 'xterm-text-layer');
  const renderer = rendererFor(buffers.length, canvas);
  return {...metrics, renderer, drawingBuffers: buffers};
}
