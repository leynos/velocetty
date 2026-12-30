/** @file Match negotiated protocol, renderer and backing dimensions to the requested packaged display. */
import {isDeepStrictEqual} from 'node:util';
import type {Trial} from './matrix';
import type {z} from 'zod';
import type {Terminal, cycle} from './observation';

/** Example: checkFixture([901,600], [900,600], 175) permits fractional rounding. */
export function checkFixture(actual: number[], expected: number[], percent: number) {
  const tolerance = percent % 100 === 0 ? 0 : 1;
  if (actual.some((value, index) => Math.abs(value - expected[index]) > tolerance))
    throw new Error('Unexpected fixture size');
}

function checkProtocol(window: Terminal['window']) {
  if (window.backend === 'wayland' && !window.wayland.attached) throw new Error('No Wayland buffer');
  if (window.backend === 'x11' && !window.x11) throw new Error('Missing X11 window');
}

const backend = {'linux-x11': 'x11', 'linux-wayland': 'wayland', wslg: 'wayland', windows: 'windows', macos: 'macos'};
/** Example: checkBackend(trial, report) rejects an X11 fallback on a Wayland trial. */
export function checkBackend(request: Trial, report: Terminal) {
  const {window, pane} = report;
  if (window.backend !== backend[request.platform]) throw new Error('Wrong compositor');
  checkProtocol(window);
  if (request.renderer !== pane.renderer || request.renderer !== report.requested.renderer)
    throw new Error('Wrong renderer');
  if (Math.abs(window.zoom * window.scaleFactor - pane.dpr) > 0.001) throw new Error('DPR mismatch');
}

function checkDrawingBuffers({pane}: Terminal, scale: NonNullable<Terminal['scale']>) {
  const {viewport, measuredBacking} = scale;
  const webgl = pane.renderer === 'webgl';
  if (pane.drawingBuffers.length !== Number(webgl) || measuredBacking !== webgl)
    throw new Error('Unexpected drawing buffer count');
  if (webgl && !isDeepStrictEqual(pane.drawingBuffers[0], viewport)) throw new Error('Stale drawing buffer');
}

/** Example: checkBacking(report) requires a measured drawing buffer only for WebGL. */
export function checkBacking(report: Terminal) {
  if (!report.scale) throw new Error('Missing backing geometry');
  checkDrawingBuffers(report, report.scale);
  checkViewport(report.scale, report.pane.dpr);
}

/** Example: checkViewport(measured, 2) tolerates at most two pixels of drift. */
function checkViewport(
  {expected, viewport}: Pick<NonNullable<Terminal['scale']>, 'expected' | 'viewport'>,
  dpr: number
) {
  const limit = Math.ceil(dpr / 2 + 1);
  if (Math.max(Math.abs(viewport.width - expected.width), Math.abs(viewport.height - expected.height)) > limit)
    throw new Error('Stale text backing');
}

export type ZoomStep = z.infer<typeof cycle>['steps'][number];

/** Example: checkZoom(sample,report,1.2) checks the negotiated DPR after zoom. */
export function checkZoom(sample: ZoomStep, report: Terminal, zoom: number) {
  const dpr = sample.telemetry.dpr.at(-1) ?? 0;
  checkViewport(sample.measured, dpr);
  if (sample.measured.measuredBacking !== (report.pane.renderer === 'webgl')) throw new Error('Changed zoom renderer');
  if (Math.abs(dpr - report.window.scaleFactor * zoom) > 0.001) throw new Error('Wrong zoom step');
}
