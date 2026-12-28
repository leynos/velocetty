/** @file Read Electron window and terminal pane measurements without changing their state. */
import type {ElectronApplication, Page} from 'playwright';
import {drawingBuffers} from '../contexts';
import {backendFor, rendererFor} from './display-policy';
import type {observeWayland} from './wayland';
import {xOwnership, type Lookup} from './x11-ownership';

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
