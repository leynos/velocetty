/** @file Exercise report decisions against injected application and renderer observations. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import type {ElectronWindowEvaluationPort} from '../replay/hidpi/display-query';
import {inspectPane, inspectWindow, observeWayland} from '../replay/hidpi/display';
import {captureFittedGrid, persistTrial, sampleFrames} from '../replay/hidpi/measure';
import {inspectCyclePane} from '../replay/hidpi/turnover';
import {configuration} from '../replay/hidpi/launch';
import {grid} from '../replay/hidpi/grid';
import {digest} from '../replay/hidpi/raster';
import {assertControlRejected, verifyDelivery, buildReport} from '../replay/hidpi/report';
import {terminal} from '../replay/hidpi/qualification/observation';

function asTestDouble<T>(value: unknown): T {
  // SAFETY: The fixture implements only the Electron calls exercised by this test.
  return value as T;
}

async function readMeasurements() {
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
  const replies = [
    [],
    {
      dpr: 1,
      logical: {width: 800, height: 400},
      terminal: {x: 0, y: 0, width: 800, height: 400, top: 0, right: 800, bottom: 400, left: 0},
      grid: {columns: 80, rows: 20},
      domRows: 0,
      cssCell: {width: 10, height: 20},
      font: {family: 'DejaVu Sans Mono', size: 14},
      canvases: [{layer: 'xterm-text-layer', css: {width: 800, height: 400}, backing: {width: 800, height: 400}}]
    }
  ];
  // SAFETY: The renderer observations are read in order, first GL buffers and then canvas metrics.
  const page = {evaluate: async (..._args: unknown[]) => replies.shift()} as Page;
  const pane = await inspectPane(page);
  return {seen, window, pane, replies};
}

test('the delivery error identifies unexpected bytes without logging them', () => {
  verifyDelivery(grid);
  const raw = Buffer.from('sample');
  expect(() => verifyDelivery(raw)).toThrow(
    `Unexpected PTY delivery: received 6 bytes (${digest(raw)}), expected ${grid.length}`
  );
  const sameLengthCorruption = Buffer.from(grid);
  sameLengthCorruption[0] = sameLengthCorruption[0] === 0 ? 1 : 0;
  expect(() => verifyDelivery(sameLengthCorruption)).toThrow(
    `Unexpected PTY delivery: received ${grid.length} bytes (${digest(sameLengthCorruption)}), expected ${grid.length}`
  );
});

test('one window query and two pane queries supply the report without a live compositor', async () => {
  const {seen, window, pane, replies} = await readMeasurements();
  expect(seen).toEqual([5]);
  expect(window.x11).toBe(true);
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
  expect(report.scale).toEqual({
    expected: {width: 800, height: 400},
    viewport: {width: 800, height: 400},
    measuredBacking: true,
    deviceCell: {width: 10, height: 20},
    imageNative: null
  });
  const packagedReport = buildReport({
    ...observations,
    window: {...window, packaged: true, versions: {electron: '45', chromium: '156'}},
    cells: digest(grid),
    hashes: Array.from({length: 3}, () => digest(grid)),
    deviations: [0, 0],
    textSurface: null
  });
  expect(terminal.parse(packagedReport).scale?.imageNative).toBeNull();
  expect(report.control).toEqual({changed: 7, rejected: false});
  expect(() => assertControlRejected(report, 'reference')).toThrow('accepted a bitmap enlargement');
  const distinct = buildReport({...observations, textSurface: {area, changed: 7, mixed: 6, bands: [5, 5, 5, 0]}});
  expect(distinct.control).toEqual({changed: 7, rejected: true});
  expect(() => assertControlRejected(distinct, 'reference')).not.toThrow();
  expect(() => assertControlRejected({control: null}, observations.config.reference)).not.toThrow();
  expect(() => assertControlRejected({control: null}, 'reference')).toThrow('Missing enlargement control');
});

function persistenceApp(events: string[], calls: {value: number}) {
  // SAFETY: The fake implements only the two nativeImage evaluations used by negativeControl.
  return asTestDouble<Parameters<typeof persistTrial>[0]['app']>({
    evaluate: async () => {
      calls.value += 1;
      events.push(`render-control:${calls.value}`);
      if (calls.value === 1) {
        return {width: 400, height: 200, data: Buffer.alloc(400 * 200 * 4).toString('base64')};
      }
      return Buffer.from('enlarged PNG').toString('base64');
    }
  });
}

function persistenceTrial(
  window: Awaited<ReturnType<typeof inspectWindow>>,
  pane: Awaited<ReturnType<typeof inspectPane>>,
  referenceHash: string
) {
  return {
    first: {width: 800, height: 400, data: Buffer.alloc(800 * 400 * 4)},
    pictures: [Buffer.from('frame-0'), Buffer.from('frame-1'), Buffer.from('frame-2')],
    deviations: [0, 0],
    hashes: [referenceHash, referenceHash, referenceHash],
    state: {
      lines: [],
      columns: 46,
      rows: 14,
      buffer: 'normal',
      cursor: [0, 0],
      scrollback: 0,
      writes: [],
      frames: [],
      font: 'DejaVu Sans Mono',
      scale: 1
    },
    cells: 'cell fingerprint',
    pane,
    window
  } satisfies Parameters<typeof persistTrial>[0]['trial'];
}

function persistencePorts(
  app: Parameters<typeof persistTrial>[0]['app'],
  reference: {info: unknown; bytes: Buffer},
  events: string[],
  saved: Map<string, Buffer | string>
) {
  return {
    lookup: async () => '',
    save: async (name: string, data: Buffer | string) => {
      saved.set(name, data);
      events.push(`save:${name}`);
    },
    loadReference: async () => {
      events.push('load-reference');
      return reference;
    },
    requestHostCapture: async (receivedApp: Parameters<typeof persistTrial>[0]['app']) => {
      expect(receivedApp).toBe(app);
      events.push('host-capture');
      return null;
    },
    xtermVersion: '5.3.0'
  } satisfies Parameters<typeof persistTrial>[0]['ports'];
}

test('trial persistence writes observations before host capture and keeps the disabled host null', async () => {
  const {window: measuredWindow, pane} = await readMeasurements();
  const events: string[] = [];
  const calls = {value: 0};
  const app = persistenceApp(events, calls);
  const referenceBytes = Buffer.from('reference PNG');
  const referenceHash = digest(referenceBytes);
  const window = {...measuredWindow, scaleFactor: 2};
  const trial = persistenceTrial(window, pane, referenceHash);
  const referenceInfo = {
    window: {scaleFactor: 1, zoom: window.zoom},
    pane: {font: pane.font, renderer: pane.renderer},
    cells: trial.cells,
    deviations: [0, 0],
    frames: [referenceHash, referenceHash, referenceHash]
  };
  const saved = new Map<string, Buffer | string>();
  const ports = persistencePorts(app, {info: referenceInfo, bytes: referenceBytes}, events, saved);
  const config = configuration(['evidence', 'default', 'canvas'], {HIDPI_REFERENCE_1X: 'reference'});
  const fonts = [
    {familyName: 'DejaVu Sans Mono', postScriptName: 'DejaVuSansMono', isCustomFont: false, glyphCount: 12}
  ];
  for (const renderer of ['canvas', 'dom'] as const) {
    const requested = configuration(['evidence', 'default', 'webgl'], {});
    const observed = {...trial, pane: {...trial.pane, renderer}};
    await expect(persistTrial({app, config: requested, ports, trial: observed, fonts})).rejects.toThrow(
      `Expected webgl, observed ${renderer}`
    );
    expect(events).toEqual([]);
    expect(saved.size).toBe(0);
  }
  const report = await persistTrial({app, config, ports, trial, fonts});

  expect(config.hostCapture).toBe(false);
  expect(events).toEqual([
    'save:app-0.png',
    'save:app-1.png',
    'save:app-2.png',
    'save:cells.json',
    'save:fonts.json',
    'load-reference',
    'render-control:1',
    'render-control:2',
    'save:enlarged.png',
    'host-capture',
    'save:report.json'
  ]);
  trial.pictures.forEach((picture, index) => expect(saved.get(`app-${index}.png`)).toEqual(picture));
  expect(saved.get('enlarged.png')).toEqual(Buffer.from('enlarged PNG'));
  expect(saved.get('cells.json')).toBe(JSON.stringify(trial.state, null, 2));
  expect(saved.get('fonts.json')).toBe(JSON.stringify(fonts, null, 2));
  expect(saved.get('report.json')).toBe(JSON.stringify(report, null, 2));
  expect(calls.value).toBe(2);
  expect(report.host).toBeNull();
  expect(report.workspaceXterm).toBe('5.3.0');
  expect(report.frames).toEqual(trial.hashes);
  expect(report.cells).toBe(trial.cells);
  expect(report.physical).toEqual({width: trial.first.width, height: trial.first.height});
  // The large payloads belong in the separate PNGs and cells.json.
  expect(report).not.toHaveProperty('pictures');
  expect(report).not.toHaveProperty('state');
  expect(report).not.toHaveProperty('first');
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

test('frame noise counts changed pixels in each independent sample against the first', async () => {
  const pictures = [Buffer.alloc(8), Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([1, 0, 0, 0, 1, 0, 0, 0])];
  let calls = 0;
  const sample = await sampleFrames(
    async () => pictures[calls++],
    async (data) => ({width: 2, height: 1, data})
  );
  expect(calls).toBe(3);
  expect(sample.pictures).toEqual(pictures);
  expect(sample.hashes).toEqual(pictures.map((picture) => digest(picture)));
  expect(sample.deviations).toEqual([1, 2]);
});

test('a DOM pane qualifies a requested DOM cycle but rejects WebGL fallback', async () => {
  const dom = {domRows: 20, grid: {rows: 20}, canvases: []};
  const replies = [[{width: 800, height: 400}], {...dom, domRows: 0}, [], dom, [], dom];
  const page = asTestDouble<Page>({evaluate: async () => replies.shift()});
  const baseline = await inspectPane(page);
  expect(baseline.renderer).toBe('webgl');
  await expect(inspectCyclePane({page, renderer: 'webgl'})).rejects.toThrow('Expected webgl, observed dom');
  const requested = configuration(['out', 'x11', 'dom'], {});
  const pane = await inspectCyclePane({page, renderer: requested.renderer});
  expect(pane.renderer).toBe('dom');
  expect(replies).toEqual([]);
});
