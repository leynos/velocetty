/** @file Exercise report decisions against injected application and renderer observations. */
import {expect, test} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import {inspectPane, inspectWindow, observeWayland} from '../replay/hidpi/display';
import {configuration} from '../replay/hidpi/launch';
import {grid} from '../replay/hidpi/grid';
import {digest} from '../replay/hidpi/raster';
import {verifyDelivery, buildReport} from '../replay/hidpi/report';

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
  const app = {
    evaluate: async (..._args: unknown[]) => ({handle: 5, pid: 15, zoom: 1})
  } as ElectronApplication;
  const window = await inspectWindow(app, observeWayland(null), async (id) => {
    seen.push(id);
    return '_NET_WM_PID(CARDINAL) = 15';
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
});
