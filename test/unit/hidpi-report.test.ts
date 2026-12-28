/** @file Exercise report decisions against injected application and renderer observations. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import type {ElectronWindowEvaluationPort} from '../replay/hidpi/display-query';
import {inspectPane, inspectWindow, observeWayland} from '../replay/hidpi/display';
import {captureFittedGrid} from '../replay/hidpi/measure';
import {configuration} from '../replay/hidpi/launch';
import {grid} from '../replay/hidpi/grid';
import {digest} from '../replay/hidpi/raster';
import {assertControlRejected, verifyDelivery, buildReport} from '../replay/hidpi/report';

test('the delivery error identifies unexpected bytes without logging them', () => {
  verifyDelivery(grid);
  const raw = Buffer.from('sample');
  expect(() => verifyDelivery(raw)).toThrow(
    `Unexpected PTY delivery: received 6 bytes (${digest(raw)}), expected ${grid.length}`
  );
});

test('one window query and two pane queries supply the report without a live compositor', async () => {
  const seen: number[] = [];
  // SAFETY: Only evaluate is called. Return serialized main-process facts without opening a window.
  const context = {
    app: {isPackaged: false, getGPUFeatureStatus: () => ({gpu_compositing: 'enabled'})},
    BrowserWindow: {
      getAllWindows: () => [
        {
          getBounds: () => ({x: 0, y: 0, width: 800, height: 600}),
          getNativeWindowHandle: () => Buffer.from([5, 0, 0, 0]),
          getContentSize: () => [800, 600],
          webContents: {getZoomFactor: () => 1}
        }
      ]
    },
    screen: {getDisplayMatching: () => ({scaleFactor: 1, size: {width: 800, height: 600}})}
  };
  const app: ElectronWindowEvaluationPort = {
    evaluate: async (callback) => callback(context)
  };
  const window = await inspectWindow(app, observeWayland(null), async (id) => {
    seen.push(id);
    return `_NET_WM_PID(CARDINAL) = ${process.pid}`;
  });
  expect(seen).toEqual([5]);
  expect(window.x11).toBe(true);
  const replies = [[], {canvases: [{layer: 'xterm-text-layer'}]}];
  // SAFETY: The renderer observations are read in order, first GL buffers and then canvas metrics.
  const page = {evaluate: async (..._args: unknown[]) => replies.shift()} as Page;
  const pane = await inspectPane(page);
  expect(pane.renderer).toBe('canvas');
  expect(replies).toHaveLength(0);
  const observations = {
    xtermVersion: '5.3.0',
    window,
    pane,
    config: configuration(['out', 'x11', 'canvas'], {}),
    cells: 'fixture',
    first: {width: 20, height: 20},
    hashes: ['a', 'b'],
    deviations: [2],
    host: null
  };
  expect(buildReport({...observations, textSurface: null}).control).toBeNull();
  const area = {left: 0, right: 20, top: 0, bottom: 10};
  const report = buildReport({...observations, textSurface: {area, changed: 7, mixed: 2, bands: [0, 0, 1, 1]}});
  expect(report.control).toEqual({changed: 7, rejected: false});
  expect(() => assertControlRejected(report)).toThrow('accepted a bitmap enlargement');
  const distinct = buildReport({...observations, textSurface: {area, changed: 7, mixed: 6, bands: [5, 5, 5, 0]}});
  expect(distinct.control).toEqual({changed: 7, rejected: true});
  expect(() => assertControlRejected(distinct)).not.toThrow();
  expect(() => assertControlRejected({control: null})).not.toThrow();
});

test('the viewport settles before the grid write and first capture', async () => {
  const calls: string[] = [];
  const fit = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const sample = captureFittedGrid({
    prepareViewport: async () => {
      calls.push('viewport');
    },
    waitForFit: async () => {
      calls.push('fit');
      entered.resolve();
      await fit.promise;
    },
    prepareGrid: async () => {
      calls.push('write');
    },
    capture: async () => {
      calls.push('capture');
      return 'frame';
    }
  });
  await Promise.race([entered.promise, sample]);
  expect(calls).toEqual(['viewport', 'fit']);
  fit.resolve();
  expect(await sample).toBe('frame');
  expect(calls).toEqual(['viewport', 'fit', 'write', 'capture']);
});
