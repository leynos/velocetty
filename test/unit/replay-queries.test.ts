/**
 * @file Guard the read-only boundary of the real Electron replay queries.
 * These doubles execute the browser callbacks from probe.ts, contexts.ts
 * and metrics.ts locally, including cleanup when Chromium rejects a query.
 */
import {test, expect} from 'bun:test';
import path from 'node:path';
import {z} from 'zod';
import type {ElectronApplication, Page} from 'playwright';
import {setupHappyDom} from '../testUtils/happy-dom';
import {corruptCell, countWrites, parsedThrough, snapshot} from '../replay/probe';
import {liveContexts} from '../replay/contexts';
import {queryPlatformFonts, createFontSampleEvaluator, type FontSampleCdpSession} from '../replay/font-sample';
import {metadata} from '../replay/metrics';
import {verifyVisualEnvironment} from '../replay/environment-verdict';
import {asRendererUid} from '@shared/types/common';
import {
  setRendererType,
  resetRendererTracking,
  getRendererWebGLContextCounts,
  getRendererFallbackReasonCounts
} from '../../app/utils/renderer-utils';

const visual = {
  display: {width: 640, height: 480, scaleFactor: 1},
  viewport: [540, 380],
  angle: 'swiftshader',
  scale: 1.2,
  fonts: [
    {postScriptName: 'BitstreamVeraSans-Roman', familyName: 'Bitstream Vera Sans', isCustomFont: false, glyphCount: 15}
  ]
};
test('reference pixels require the recorded font, scale and display', () => {
  expect(() => verifyVisualEnvironment(visual)).not.toThrow();
  for (const fault of [
    {fonts: []},
    {fonts: [{postScriptName: 'DejaVuSansMono', glyphCount: 15}]},
    {angle: 'metal'},
    {viewport: [640, 480]},
    {display: {...visual.display, width: 800}},
    {scale: 2}
  ]) {
    expect(() => verifyVisualEnvironment({...visual, ...fault})).toThrow('Unexpected replay');
  }
});

function fakePage(rejectFonts: boolean) {
  const cdp = {
    detach: async () => {},
    send: async (method: string) => {
      if (method === 'CSS.getPlatformFontsForNode' && rejectFonts) throw new Error('font read failed');
      return {root: {nodeId: 1}, nodeId: 2, fonts: visual.fonts};
    }
  };
  // SAFETY: These helpers use only evaluate, evaluateHandle and the CDP session.
  const page = {
    evaluate: async <A, R>(read: (arg: A) => R, arg: A) => read(arg),
    evaluateHandle: async <A>(read: () => A) => {
      const value = read();
      return {evaluate: async <R>(query: (arg: A) => R) => query(value), dispose: async () => {}};
    },
    context: () => ({newCDPSession: async () => cdp})
  };
  return z
    .custom<Page>(
      (candidate) =>
        z.object({evaluate: z.function(), evaluateHandle: z.function(), context: z.function()}).safeParse(candidate)
          .success
    )
    .parse(page);
}

function fontSampleSession(): FontSampleCdpSession {
  return {
    enableDom: async () => {
      throw new Error('Read-only query enabled DOM');
    },
    enableCss: async () => {
      throw new Error('Read-only query enabled CSS');
    },
    getDocument: async () => ({root: {nodeId: 1}}),
    querySelector: async () => ({nodeId: 2}),
    getPlatformFonts: async () => ({fonts: visual.fonts}),
    detach: async () => {}
  };
}

test('snapshot, context and platform-font queries preserve browser state', async () => {
  const cleanup = await setupHappyDom();
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const scale = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  const term = {
    cols: 12,
    rows: 4,
    buffer: {active: {length: 0, cursorX: 0, cursorY: 0, baseY: 0, type: 'normal'}},
    options: {fontFamily: 'monospace', fontSize: 14}
  };
  const probe = {
    term,
    writes: [
      {data: 'é', lag: 0},
      {data: 'pending', lag: -1}
    ],
    frames: []
  };
  const before = structuredClone(probe);
  try {
    const page = fakePage(false);
    Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
    Reflect.deleteProperty(globalThis, '__baudProbe');
    await expect(snapshot(page)).rejects.toThrow('probe not installed');
    Object.defineProperty(globalThis, '__baudProbe', {value: probe, configurable: true});
    Object.defineProperty(globalThis, 'devicePixelRatio', {value: 1, configurable: true});
    expect(await snapshot(page)).toMatchObject({columns: 12, rows: 4});
    expect(await parsedThrough(page, 2)).toBe(true);
    expect(await parsedThrough(page, 3)).toBe(false);
    expect(await countWrites(page)).toBe(2);
    expect(probe).toEqual(before);
    expect(await liveContexts(page)).toBe(0);
    const sample = document.createElement('span');
    sample.id = 'baud-font-sample';
    document.body.append(sample);
    const original = document.body.innerHTML;
    expect(await queryPlatformFonts(createFontSampleEvaluator(page), fontSampleSession())).toEqual(visual.fonts);
    expect(document.body.innerHTML).toBe(original);
    expect(probe).toEqual(before);
  } finally {
    if (previous) Object.defineProperty(globalThis, '__baudProbe', previous);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
    if (scale) Object.defineProperty(globalThis, 'devicePixelRatio', scale);
    else Reflect.deleteProperty(globalThis, 'devicePixelRatio');
    cleanup();
  }
});

test('a failed probe read disposes its acquired browser handle', async () => {
  const failure = new Error('probe read failed');
  let disposed = false;
  const page = z
    .custom<Page>(() => true)
    .parse({
      evaluateHandle: async () => ({
        evaluate: async () => {
          throw failure;
        },
        dispose: async () => {
          disposed = true;
        }
      })
    });
  await expect(snapshot(page)).rejects.toBe(failure);
  expect(disposed).toBe(true);
});

class Context {
  constructor(private readonly lost: boolean) {}
  isContextLost() {
    return this.lost;
  }
}

const rendererNode = (gl: Context) => ({webglAddon: {_renderer: {_gl: gl}}});

test('mounted fibres count a shared live context once and ignore a lost context', async () => {
  const cleanup = await setupHappyDom();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'WebGL2RenderingContext');
  const shared = new Context(false);
  try {
    Object.defineProperty(globalThis, 'WebGL2RenderingContext', {value: Context, configurable: true});
    for (const extra of [new Context(true), new Context(false)]) {
      const wrapper = document.createElement('div');
      wrapper.className = 'term_wrapper';
      const fibre = {stateNode: rendererNode(shared), return: {stateNode: rendererNode(extra)}};
      Object.defineProperty(wrapper, '__reactFiber$test', {value: fibre});
      document.body.append(wrapper);
    }
    expect(await liveContexts(fakePage(false))).toBe(2);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'WebGL2RenderingContext', previous);
    else Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
    cleanup();
  }
});

const state = () => ({contexts: getRendererWebGLContextCounts(), fallbacks: getRendererFallbackReasonCounts()});

test('metadata reads the renderer counters without changing them', async () => {
  resetRendererTracking();
  try {
    setRendererType(asRendererUid('first'), 'WebGL');
    setRendererType(asRendererUid('second'), 'WebGL');
    setRendererType(asRendererUid('second'), 'Canvas', 'context-loss');
    const before = {contexts: {current: 1, peak: 2}, fallbacks: {'context-loss': 1}};
    const runtime = {
      app: {
        getAppMetrics: () => [],
        getLocale: () => 'en-US',
        commandLine: {getSwitchValue: () => visual.angle},
        getGPUFeatureStatus: () => ({})
      },
      screen: {getPrimaryDisplay: () => visual.display},
      BrowserWindow: {getAllWindows: () => [{getContentSize: () => visual.viewport, sessions: new Map()}]}
    };
    const app = {
      evaluateHandle: async <R>(load: (source: typeof runtime, file: string) => R, file: string) => load(runtime, file),
      evaluate: async <R, Input>(read: (source: typeof runtime, input: Input) => R, input: Input) =>
        read(runtime, input)
    };
    const application = z
      .custom<ElectronApplication>((candidate) => z.object({evaluate: z.function()}).safeParse(candidate).success)
      .parse(app);
    expect(
      await metadata(application, {
        rendererUtilsPath: path.resolve('app/utils/renderer-utils.ts'),
        lang: 'C.UTF-8'
      })
    ).toMatchObject({
      ...before,
      lang: 'C.UTF-8',
      unownedWebGL: 1
    });
    expect(state()).toEqual(before);
  } finally {
    resetRendererTracking();
  }
});

test('deliberate corruption bypasses the delivered-write log', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const scale = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  const writes = [{data: 'scheduled', lag: 2}];
  const controls: string[] = [];
  const term = {
    cols: 12,
    rows: 4,
    buffer: {active: {length: 0, cursorX: 0, cursorY: 0, baseY: 0, type: 'normal'}},
    options: {fontFamily: 'monospace'},
    write(data: string, done: () => void) {
      writes.push({data, lag: 1});
      done();
    }
  };
  const inject = (data: string, done: () => void) => {
    controls.push(data);
    done();
  };
  try {
    const page = fakePage(false);
    Object.defineProperty(globalThis, '__baudProbe', {value: {term, writes, frames: [], inject}, configurable: true});
    Object.defineProperty(globalThis, 'devicePixelRatio', {value: 1, configurable: true});
    const before = structuredClone(await snapshot(page));
    await corruptCell(page);
    const after = await snapshot(page);
    expect(after.writes).toEqual(before.writes);
    expect(controls).toEqual(['\x1B[H!']);
  } finally {
    if (previous) Object.defineProperty(globalThis, '__baudProbe', previous);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
    if (scale) Object.defineProperty(globalThis, 'devicePixelRatio', scale);
    else Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  }
});
