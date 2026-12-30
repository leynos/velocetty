/** @file Read Electron window and terminal pane measurements without changing their state. */
import type {ElectronApplication, Page} from 'playwright';
import {drawingBuffers} from '../contexts';
import {backendFor, rendererFor} from './display-policy';
import type {observeWayland} from './wayland';
import {xOwnership, type Lookup} from './x11-ownership';

type WindowBounds = Readonly<{x: number; y: number; width: number; height: number}>;
type WindowQueryTarget = Readonly<{
  getBounds: () => WindowBounds;
  getNativeWindowHandle: () => Buffer;
  getContentSize: () => readonly number[];
  webContents: Readonly<{getZoomFactor: () => number}>;
}>;
type WindowEvaluationContext = Readonly<{
  app: Readonly<{isPackaged: boolean; getGPUFeatureStatus: () => Readonly<{gpu_compositing: string}>}>;
  BrowserWindow: Readonly<{getAllWindows: () => readonly WindowQueryTarget[]}>;
  screen: Readonly<{
    getDisplayMatching: (bounds: WindowBounds) => Readonly<{
      scaleFactor: number;
      size: Readonly<{width: number; height: number}>;
    }>;
  }>;
}>;
export type ElectronWindowEvaluationPort = Readonly<{
  evaluate: <Result>(callback: (context: WindowEvaluationContext) => Result) => Promise<Result>;
}>;

/** Example: adapt the full Playwright application before passing it to inspectWindow. */
export function electronWindowEvaluationPort(app: ElectronApplication): ElectronWindowEvaluationPort {
  return {evaluate: (callback) => app.evaluate(callback)};
}

/** Example: inspectWindow(electronWindowEvaluationPort(app), protocol, lookup) checks an XID. */
export async function inspectWindow(
  app: ElectronWindowEvaluationPort,
  protocol: ReturnType<typeof observeWayland>,
  lookup: Lookup
) {
  const {handle, handleCause, pid, ...info} = await app.evaluate(({app: electron, BrowserWindow, screen}) => {
    const window = BrowserWindow.getAllWindows()[0];
    const display = screen.getDisplayMatching(window.getBounds());
    const nativeHandle = window.getNativeWindowHandle();
    return {
      handle: nativeHandle.length >= 4 ? nativeHandle.readUInt32LE(0) : undefined,
      handleCause:
        nativeHandle.length >= 4
          ? undefined
          : `Native window handle contains ${nativeHandle.length} bytes; expected at least 4`,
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
  const ownership = await xOwnership(handle, pid, lookup, handleCause);
  const wayland = protocol.read();
  const backend = backendFor(ownership.kind, wayland.attached);
  const x11 = ownership.kind === 'unavailable' ? null : ownership.kind === 'owned';
  return {...info, backend, x11, wayland};
}

/** Example: inspectPane(page) measures existing 2D and WebGL layers without allocating a context. */
export async function inspectPane(page: Page) {
  const buffers = await drawingBuffers(page);
  const metrics = await page.evaluate(() => {
    const screen = globalThis.__baudProbe.term.element?.querySelector('.xterm-screen');
    if (!screen) throw new Error('Missing terminal viewport');
    const {term} = globalThis.__baudProbe;
    const bounds = screen.getBoundingClientRect();
    const canvases = Array.from(screen.querySelectorAll('canvas'), (layer) => {
      const {width, height, x, y} = layer.getBoundingClientRect();
      return {
        layer: layer.className,
        offset: {x: x - bounds.x, y: y - bounds.y},
        css: {width, height},
        backing: {width: layer.width, height: layer.height}
      };
    });
    return {
      dpr: devicePixelRatio,
      logical: {width: innerWidth, height: innerHeight},
      terminal: bounds.toJSON(),
      domRows: screen.querySelectorAll('.xterm-rows > div').length,
      grid: {columns: term.cols, rows: term.rows},
      cssCell: {width: bounds.width / term.cols, height: bounds.height / term.rows},
      font: {family: term.options.fontFamily, size: term.options.fontSize},
      canvases
    };
  });
  const canvas = metrics.canvases.some((item) => item.layer === 'xterm-text-layer');
  const renderer = rendererFor(buffers.length, canvas, metrics.domRows > 0 && metrics.domRows === metrics.grid.rows);
  return {...metrics, renderer, drawingBuffers: buffers};
}
