/** @file Observe the synthetic pane's existing drawing surfaces and compositor evidence. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {ElectronApplication, Page} from 'playwright';
import {drawingBuffers} from '../contexts';

/** Example: observeWayland(app) retains protocol facts, never surface titles or user data. */
export function observeWayland(app: ElectronApplication) {
  const result = {attached: false, scales: new Set<number>(), protocols: new Set<string>()};
  let tail = '';
  app.process().stderr?.on('data', (chunk: Buffer) => {
    const lines = (tail + chunk.toString()).split('\n');
    tail = (lines.pop() ?? '').slice(-1024);
    for (const line of lines) {
      if (/wl_surface[@#]\d+\.attach\(wl_buffer/.test(line)) result.attached = true;
      const scale = /(?:wl_output[@#]\d+\.scale|wl_surface[@#]\d+\.set_buffer_scale)\((\d+)\)/.exec(line);
      if (scale) result.scales.add(Number(scale[1]));
      const protocol =
        /"(wl_output|wl_compositor|wp_fractional_scale_manager_v1|wp_viewporter|xdg_wm_base)", (\d+)/.exec(line);
      if (protocol) result.protocols.add(`${protocol[1]} v${protocol[2]}`);
    }
  });
  return () => ({attached: result.attached, scales: [...result.scales], protocols: [...result.protocols]});
}

async function ownsXWindow(id: number, pid: number) {
  if (!id) return false;
  try {
    const {stdout} = await promisify(execFile)('xprop', ['-id', String(id), '_NET_WM_PID'], {timeout: 3000});
    return stdout.trim() === `_NET_WM_PID(CARDINAL) = ${pid}`;
  } catch {
    // Missing X11 utilities or a compositor with no Xwayland leave the backend unconfirmed.
    return false;
  }
}

/** Example: inspectWindow(app, protocol) validates an X11 window ID against the application PID. */
export async function inspectWindow(app: ElectronApplication, protocol: ReturnType<typeof observeWayland>) {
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
  const x11 = await ownsXWindow(handle, pid);
  const wayland = protocol();
  const connected = x11 ? 'x11' : 'wayland';
  const backend = x11 === wayland.attached ? 'unconfirmed' : connected;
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
  const fallback = canvas ? 'canvas' : 'unconfirmed';
  const renderer = buffers.length === 1 ? 'webgl' : fallback;
  return {...metrics, renderer, drawingBuffers: buffers};
}
