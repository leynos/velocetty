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
import {snapshot} from '../replay/probe';
import {liveContexts} from '../replay/contexts';
import {metadata, probeTemporaryFontSample, verifyVisualEnvironment} from '../replay/metrics';
import {getRendererWebGLContextCounts, getRendererFallbackReasonCounts} from '../../app/utils/renderer-utils';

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

test('snapshot and context queries preserve the mounted terminal and font probes remove their node', async () => {
  const cleanup = await setupHappyDom();
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const scale = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  const term = {
    cols: 12,
    rows: 4,
    buffer: {active: {length: 0, cursorX: 0, cursorY: 0, baseY: 0, type: 'normal'}},
    options: {fontFamily: 'monospace', fontSize: 14}
  };
  const probe = {term, writes: [], frames: []};
  const before = structuredClone(probe);
  try {
    const page = fakePage(false);
    Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
    Reflect.deleteProperty(globalThis, '__baudProbe');
    await expect(snapshot(page)).rejects.toThrow('probe not installed');
    Object.defineProperty(globalThis, '__baudProbe', {value: probe, configurable: true});
    Object.defineProperty(globalThis, 'devicePixelRatio', {value: 1, configurable: true});
    const original = document.body.innerHTML;
    expect(await snapshot(page)).toMatchObject({columns: 12, rows: 4});
    expect(await liveContexts(page)).toBe(0);
    expect(await probeTemporaryFontSample(page)).toEqual(visual.fonts);
    expect(document.body.innerHTML).toBe(original);
    await expect(probeTemporaryFontSample(fakePage(true))).rejects.toThrow('font read failed');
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

const state = () => ({contexts: getRendererWebGLContextCounts(), fallbacks: getRendererFallbackReasonCounts()});

test('metadata reads the renderer counters without changing them', async () => {
  const before = structuredClone(state());
  const runtime = {
    app: {
      getAppMetrics: () => [],
      getLocale: () => 'en-US',
      commandLine: {getSwitchValue: () => visual.angle},
      getGPUFeatureStatus: () => ({})
    },
    screen: {getPrimaryDisplay: () => visual.display},
    BrowserWindow: {getAllWindows: () => [{getContentSize: () => visual.viewport}]}
  };
  // SAFETY: Only the main-process evaluate callback is needed in this unit test.
  const app = {
    evaluate: async <R>(read: (source: typeof runtime, modulePath: string) => R) =>
      read(runtime, path.resolve('app/utils/renderer-utils.ts'))
  };
  const application = z
    .custom<ElectronApplication>((candidate) => z.object({evaluate: z.function()}).safeParse(candidate).success)
    .parse(app);
  expect(await metadata(application)).toMatchObject(before);
  expect(state()).toEqual(before);
});
