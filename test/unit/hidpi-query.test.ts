/** @file Verify native-window and renderer queries preserve state and missing-handle causes. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {inspectPane, inspectWindow, type ElectronWindowEvaluationPort} from '../replay/hidpi/display-query';
import {observeWayland} from '../replay/hidpi/wayland';
import {xOwnership, type Lookup} from '../replay/hidpi/x11-ownership';

function read<T>(calls: string[], name: string, value: T) {
  return () => {
    calls.push(name);
    return value;
  };
}

function forbid(writes: string[], name: string) {
  return (..._args: unknown[]) => {
    writes.push(name);
    throw new Error(`Read-only query called mutation ${name}`);
  };
}

function windowFixture(nativeHandle: Buffer) {
  const calls: string[] = [];
  const writes: string[] = [];
  const window = {
    getBounds: read(calls, 'window.getBounds', {x: 0, y: 0, width: 800, height: 600}),
    getNativeWindowHandle: read(calls, 'window.getNativeWindowHandle', nativeHandle),
    getContentSize: read(calls, 'window.getContentSize', [800, 600]),
    setContentSize: forbid(writes, 'window.setContentSize'),
    webContents: {
      getZoomFactor: read(calls, 'window.webContents.getZoomFactor', 1),
      send: forbid(writes, 'window.webContents.send')
    }
  };
  const context = {
    app: {
      isPackaged: false,
      getGPUFeatureStatus: read(calls, 'electron.getGPUFeatureStatus', {gpu_compositing: 'enabled'})
    },
    BrowserWindow: {getAllWindows: read(calls, 'BrowserWindow.getAllWindows', [window])},
    screen: {
      getDisplayMatching: read(calls, 'screen.getDisplayMatching', {
        scaleFactor: 2,
        size: {width: 1920, height: 1080}
      })
    }
  };
  // SAFETY: inspectWindow uses only evaluate, and this fake supplies the exact objects its callback reads.
  const app: ElectronWindowEvaluationPort = {
    evaluate: async (callback) => {
      calls.push('electron.evaluate');
      return callback(context);
    }
  };
  return {app, calls, writes};
}

function replaceGlobal(name: string, value: unknown) {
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

  constructor(private readonly calls: string[]) {}

  isContextLost() {
    this.calls.push('gl.isContextLost');
    return false;
  }
}

function paneDocument(calls: string[], writes: string[], gl: FakeWebGL2RenderingContext) {
  const termWrapper = {};
  Object.defineProperty(termWrapper, '__reactFiber$query-test', {
    value: {stateNode: {webglAddon: {_renderer: {_gl: gl}}}}
  });
  const canvas = {
    className: 'xterm-text-layer',
    width: 1200,
    height: 640,
    getBoundingClientRect: read(calls, 'canvas.getBoundingClientRect', {width: 600, height: 320}),
    getContext: forbid(writes, 'canvas.getContext')
  };
  const screen = {
    getBoundingClientRect: () => {
      calls.push('screen.getBoundingClientRect');
      return {
        width: 600,
        height: 320,
        toJSON: () => ({x: 0, y: 0, width: 600, height: 320, top: 0, right: 600, bottom: 320, left: 0})
      };
    },
    querySelectorAll: (selector: string) => {
      calls.push(`screen.querySelectorAll:${selector}`);
      return selector === 'canvas' ? [canvas] : [];
    }
  };
  return {
    querySelector: (selector: string) => {
      calls.push(`document.querySelector:${selector}`);
      return selector === '.xterm-screen' ? screen : null;
    },
    querySelectorAll: (selector: string) => {
      calls.push(`document.querySelectorAll:${selector}`);
      return selector === '.term_wrapper' ? [termWrapper] : [];
    }
  };
}

function paneFixture() {
  const calls: string[] = [];
  const writes: string[] = [];
  const term = {
    cols: 80,
    rows: 24,
    options: {fontFamily: 'Example Mono', fontSize: 12},
    resize: forbid(writes, 'term.resize'),
    reset: forbid(writes, 'term.reset'),
    write: forbid(writes, 'term.write')
  };
  const evaluate = async <Result>(callback: () => Result): Promise<Result> => {
    calls.push('page.evaluate');
    return callback();
  };
  // SAFETY: inspectPane uses only evaluate; the fake executes its read callback with these globals installed.
  const page = {evaluate} as Page;
  const gl = new FakeWebGL2RenderingContext(calls);
  const restore = [
    replaceGlobal('document', paneDocument(calls, writes, gl)),
    replaceGlobal('WebGL2RenderingContext', FakeWebGL2RenderingContext),
    replaceGlobal('devicePixelRatio', 2),
    replaceGlobal('innerWidth', 900),
    replaceGlobal('innerHeight', 600),
    replaceGlobal('__baudProbe', {term})
  ];

  return {
    calls,
    writes,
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
    fixture.calls.push(`xprop.lookup:${id}`);
    return `_NET_WM_PID(CARDINAL) = ${process.pid}`;
  });

  expect(result.backend).toBe('unconfirmed');
  expect(result.x11).toBeNull();
  expect(fixture.calls).not.toContain('xprop.lookup:5');
  expect(fixture.writes).toEqual([]);
});

test('inspectWindow makes only read calls through its application and X11 ports', async () => {
  const fixture = windowFixture(Buffer.from([5, 0, 0, 0]));
  const result = await inspectWindow(fixture.app, observeWayland(null), async (id) => {
    fixture.calls.push(`xprop.lookup:${id}`);
    return `_NET_WM_PID(CARDINAL) = ${process.pid}`;
  });

  expect(result.x11).toBe(true);
  expect(result.backend).toBe('x11');
  expect(fixture.calls).toEqual([
    'electron.evaluate',
    'BrowserWindow.getAllWindows',
    'window.getBounds',
    'screen.getDisplayMatching',
    'window.getNativeWindowHandle',
    'window.getContentSize',
    'window.webContents.getZoomFactor',
    'electron.getGPUFeatureStatus',
    'xprop.lookup:5'
  ]);
  expect(fixture.writes).toEqual([]);
});

test('inspectPane reads mounted renderer state without resizing, resetting or writing', async () => {
  const fixture = paneFixture();

  try {
    const result = await inspectPane(fixture.page);
    expect(result).toMatchObject({
      renderer: 'webgl',
      drawingBuffers: [{width: 1200, height: 640}],
      logical: {width: 900, height: 600},
      dpr: 2,
      cssCell: {width: 7.5, height: 13.333333333333334},
      font: {family: 'Example Mono', size: 12}
    });
    expect(fixture.calls).toEqual([
      'page.evaluate',
      'document.querySelectorAll:.term_wrapper',
      'gl.isContextLost',
      'page.evaluate',
      'document.querySelector:.xterm-screen',
      'screen.getBoundingClientRect',
      'screen.querySelectorAll:canvas',
      'canvas.getBoundingClientRect'
    ]);
    expect(fixture.writes).toEqual([]);
  } finally {
    fixture.restore();
  }
});
