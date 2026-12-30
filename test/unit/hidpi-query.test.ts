/** @file Verify native-window and renderer queries preserve state and missing-handle causes. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {inspectPane, inspectWindow, type ElectronWindowEvaluationPort} from '../replay/hidpi/display-query';
import {observeWayland} from '../replay/hidpi/wayland';
import {xOwnership, type Lookup} from '../replay/hidpi/x11-ownership';

enum ReadOperation {
  ElectronEvaluate = 'electron.evaluate',
  WindowBounds = 'window.getBounds',
  NativeWindowHandle = 'window.getNativeWindowHandle',
  ContentSize = 'window.getContentSize',
  ZoomFactor = 'window.webContents.getZoomFactor',
  GpuStatus = 'electron.getGPUFeatureStatus',
  BrowserWindowList = 'BrowserWindow.getAllWindows',
  DisplayMatching = 'screen.getDisplayMatching',
  X11Lookup = 'xprop.lookup',
  PageEvaluate = 'page.evaluate',
  ContextLost = 'gl.isContextLost',
  CanvasBounds = 'canvas.getBoundingClientRect',
  ScreenBounds = 'screen.getBoundingClientRect',
  ScreenQuerySelectorAll = 'screen.querySelectorAll',
  DocumentQuerySelector = 'document.querySelector',
  DocumentQuerySelectorAll = 'document.querySelectorAll'
}

enum WriteOperation {
  SetContentSize = 'window.setContentSize',
  SendWebContents = 'window.webContents.send',
  GetCanvasContext = 'canvas.getContext',
  ResizeTerm = 'term.resize',
  ResetTerm = 'term.reset',
  WriteTerm = 'term.write'
}

enum GlobalSlot {
  Document = 'document',
  WebGL2RenderingContext = 'WebGL2RenderingContext',
  DevicePixelRatio = 'devicePixelRatio',
  InnerWidth = 'innerWidth',
  InnerHeight = 'innerHeight',
  BaudProbe = '__baudProbe'
}

enum QuerySelector {
  Canvas = 'canvas',
  DomRows = '.xterm-rows > div',
  TerminalScreen = '.xterm-screen',
  TermWrapper = '.term_wrapper'
}

type ReadEvent = Readonly<{
  operation: ReadOperation;
  selector?: QuerySelector;
  xid?: number;
}>;

type QueryTrace = {readonly calls: ReadEvent[]; readonly writes: WriteOperation[]};

function trace(): QueryTrace {
  return {calls: [], writes: []};
}

function read<T>(queryTrace: QueryTrace, operation: ReadOperation, value: T) {
  return () => {
    queryTrace.calls.push({operation});
    return value;
  };
}

function forbid(queryTrace: QueryTrace, operation: WriteOperation) {
  return (..._args: unknown[]) => {
    queryTrace.writes.push(operation);
    throw new Error(`Read-only query called mutation ${operation}`);
  };
}

function windowFixture(nativeHandle: Buffer) {
  const queryTrace = trace();
  const window = {
    getBounds: read(queryTrace, ReadOperation.WindowBounds, {x: 0, y: 0, width: 800, height: 600}),
    getNativeWindowHandle: read(queryTrace, ReadOperation.NativeWindowHandle, nativeHandle),
    getContentSize: read(queryTrace, ReadOperation.ContentSize, [800, 600]),
    setContentSize: forbid(queryTrace, WriteOperation.SetContentSize),
    webContents: {
      getZoomFactor: read(queryTrace, ReadOperation.ZoomFactor, 1),
      send: forbid(queryTrace, WriteOperation.SendWebContents)
    }
  };
  const context = {
    app: {
      isPackaged: false,
      getGPUFeatureStatus: read(queryTrace, ReadOperation.GpuStatus, {gpu_compositing: 'enabled'})
    },
    BrowserWindow: {getAllWindows: read(queryTrace, ReadOperation.BrowserWindowList, [window])},
    screen: {
      getDisplayMatching: read(queryTrace, ReadOperation.DisplayMatching, {
        scaleFactor: 2,
        size: {width: 1920, height: 1080}
      })
    }
  };
  // SAFETY: inspectWindow uses only evaluate, and this fake supplies the exact objects its callback reads.
  const app: ElectronWindowEvaluationPort = {
    evaluate: async (callback) => {
      queryTrace.calls.push({operation: ReadOperation.ElectronEvaluate});
      return callback(context);
    }
  };
  return {app, queryTrace};
}

function replaceGlobal(name: GlobalSlot, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {configurable: true, enumerable: true, writable: true, value});
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  };
}

class FakeWebGL2RenderingContext {
  readonly drawingBufferWidth = 1200;
  readonly drawingBufferHeight = 640;

  constructor(private readonly queryTrace: QueryTrace) {}

  isContextLost() {
    this.queryTrace.calls.push({operation: ReadOperation.ContextLost});
    return false;
  }
}

function paneDocument(queryTrace: QueryTrace, gl: FakeWebGL2RenderingContext, domRows?: number) {
  const termWrapper = {};
  Object.defineProperty(termWrapper, '__reactFiber$query-test', {
    value: {stateNode: {webglAddon: {_renderer: {_gl: gl}}}}
  });
  const canvas = {
    className: 'xterm-text-layer',
    width: 1200,
    height: 640,
    getBoundingClientRect: read(queryTrace, ReadOperation.CanvasBounds, {width: 600, height: 320, x: 21, y: 7}),
    getContext: forbid(queryTrace, WriteOperation.GetCanvasContext)
  };
  const screen = {
    getBoundingClientRect: () => {
      queryTrace.calls.push({operation: ReadOperation.ScreenBounds});
      return {
        x: 17,
        y: 10,
        width: 600,
        height: 320,
        toJSON: () => ({x: 17, y: 10, width: 600, height: 320, top: 10, right: 617, bottom: 330, left: 17})
      };
    },
    querySelectorAll: (selector: QuerySelector) => {
      queryTrace.calls.push({operation: ReadOperation.ScreenQuerySelectorAll, selector});
      if (domRows !== undefined) return selector === QuerySelector.DomRows ? Array.from({length: domRows}) : [];
      return selector === QuerySelector.Canvas ? [canvas] : [];
    }
  };
  return {
    querySelector: (selector: QuerySelector) => {
      queryTrace.calls.push({operation: ReadOperation.DocumentQuerySelector, selector});
      return selector === QuerySelector.TerminalScreen ? screen : null;
    },
    querySelectorAll: (selector: QuerySelector) => {
      queryTrace.calls.push({operation: ReadOperation.DocumentQuerySelectorAll, selector});
      return domRows === undefined && selector === QuerySelector.TermWrapper ? [termWrapper] : [];
    }
  };
}

function paneFixture(domRows?: number) {
  const queryTrace = trace();
  const term = {
    element: paneDocument(queryTrace, new FakeWebGL2RenderingContext(queryTrace), domRows),
    cols: 80,
    rows: 24,
    options: {fontFamily: 'Example Mono', fontSize: 12},
    resize: forbid(queryTrace, WriteOperation.ResizeTerm),
    reset: forbid(queryTrace, WriteOperation.ResetTerm),
    write: forbid(queryTrace, WriteOperation.WriteTerm)
  };
  const evaluate = async <Result>(callback: () => Result): Promise<Result> => {
    queryTrace.calls.push({operation: ReadOperation.PageEvaluate});
    return callback();
  };
  // SAFETY: inspectPane uses only evaluate; the fake executes its read callback with these globals installed.
  const page = {evaluate} as Page;
  const gl = new FakeWebGL2RenderingContext(queryTrace);
  const restore = [
    replaceGlobal(GlobalSlot.Document, paneDocument(queryTrace, gl, domRows === undefined ? undefined : 99)),
    replaceGlobal(GlobalSlot.WebGL2RenderingContext, FakeWebGL2RenderingContext),
    replaceGlobal(GlobalSlot.DevicePixelRatio, 2),
    replaceGlobal(GlobalSlot.InnerWidth, 900),
    replaceGlobal(GlobalSlot.InnerHeight, 600),
    replaceGlobal(GlobalSlot.BaudProbe, {term})
  ];

  return {
    queryTrace,
    page,
    restore: () => {
      while (restore.length > 0) restore.pop()?.();
    }
  };
}

test('only zero or null handles are foreign while missing handles retain their cause', async () => {
  const lookups: number[] = [];
  const lookup: Lookup = async (id) => {
    lookups.push(id);
    return '_NET_WM_PID(CARDINAL) = 15';
  };
  const cause = new Error('native handle buffer was short');

  expect(await xOwnership(0, 15, lookup)).toEqual({kind: 'foreign'});
  expect(await xOwnership(null, 15, lookup)).toEqual({kind: 'foreign'});
  expect(await xOwnership(undefined, 15, lookup, cause)).toEqual({kind: 'unavailable', cause});
  expect(lookups).toEqual([]);
});

test('inspectWindow reports a truncated native handle as unconfirmed without querying X11', async () => {
  const fixture = windowFixture(Buffer.from([5, 0, 0]));
  const result = await inspectWindow(fixture.app, observeWayland(null), async (id) => {
    fixture.queryTrace.calls.push({operation: ReadOperation.X11Lookup, xid: id});
    return `_NET_WM_PID(CARDINAL) = ${process.pid}`;
  });

  expect(result.backend).toBe('unconfirmed');
  expect(result.x11).toBeNull();
  expect(fixture.queryTrace.calls).not.toContainEqual({operation: ReadOperation.X11Lookup, xid: 5});
  expect(fixture.queryTrace.writes).toEqual([]);
});

test('inspectWindow makes only read calls through its application and X11 ports', async () => {
  const fixture = windowFixture(Buffer.from([5, 0, 0, 0]));
  const result = await inspectWindow(fixture.app, observeWayland(null), async (id) => {
    fixture.queryTrace.calls.push({operation: ReadOperation.X11Lookup, xid: id});
    return `_NET_WM_PID(CARDINAL) = ${process.pid}`;
  });

  expect(result.x11).toBe(true);
  expect(result.backend).toBe('x11');
  expect(result).toMatchObject({
    scaleFactor: 2,
    displaySize: {width: 1920, height: 1080},
    contentSize: [800, 600],
    zoom: 1
  });
  expect(fixture.queryTrace.calls).toEqual([
    {operation: ReadOperation.ElectronEvaluate},
    {operation: ReadOperation.BrowserWindowList},
    {operation: ReadOperation.WindowBounds},
    {operation: ReadOperation.DisplayMatching},
    {operation: ReadOperation.NativeWindowHandle},
    {operation: ReadOperation.ContentSize},
    {operation: ReadOperation.ZoomFactor},
    {operation: ReadOperation.GpuStatus},
    {operation: ReadOperation.X11Lookup, xid: 5}
  ]);
  expect(fixture.queryTrace.writes).toEqual([]);
});

test('inspectPane reads mounted renderer state without resizing, resetting or writing', async () => {
  const fixture = paneFixture();

  try {
    const result = await inspectPane(fixture.page);
    expect(result).toMatchObject({
      renderer: 'webgl',
      canvases: [{offset: {x: 4, y: -3}}],
      drawingBuffers: [{width: 1200, height: 640}],
      logical: {width: 900, height: 600},
      dpr: 2,
      cssCell: {width: 7.5, height: 13.333333333333334},
      font: {family: 'Example Mono', size: 12}
    });
    expect(fixture.queryTrace.calls).toEqual([
      {operation: ReadOperation.PageEvaluate},
      {operation: ReadOperation.DocumentQuerySelectorAll, selector: QuerySelector.TermWrapper},
      {operation: ReadOperation.ContextLost},
      {operation: ReadOperation.PageEvaluate},
      {operation: ReadOperation.DocumentQuerySelector, selector: QuerySelector.TerminalScreen},
      {operation: ReadOperation.ScreenBounds},
      {operation: ReadOperation.ScreenQuerySelectorAll, selector: QuerySelector.Canvas},
      {operation: ReadOperation.CanvasBounds},
      {operation: ReadOperation.ScreenQuerySelectorAll, selector: QuerySelector.DomRows}
    ]);
    expect(fixture.queryTrace.writes).toEqual([]);
  } finally {
    fixture.restore();
  }
});

for (const rows of [0, 23, 24, 25]) {
  test(`inspectPane classifies ${rows} visible DOM rows against a 24-row grid`, async () => {
    const fixture = paneFixture(rows);
    try {
      const pane = await inspectPane(fixture.page);
      expect(pane.domRows).toBe(rows);
      expect(pane.renderer).toBe(rows === 24 ? 'dom' : 'unconfirmed');
    } finally {
      fixture.restore();
    }
  });
}
