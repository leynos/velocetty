/** @file Validate packaged probe evidence without relying on the harness workspace's xterm version. */
import {z} from 'zod';
import {fingerprint} from '../../compare';
import {assertGrid, geometry, grid, normalizedCellDigest} from '../grid';
import {digest} from '../raster';
import type {Trial} from './matrix';

const positive = z.number().positive();
const count = z.number().int().nonnegative();
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const size = z.object({width: positive, height: positive});
const display = z.object({
  packaged: z.literal(true),
  versions: z.object({electron: z.string(), chromium: z.string()}),
  backend: z.string(),
  scaleFactor: positive,
  contentSize: z.tuple([positive, positive]),
  zoom: positive,
  gpu: z.object({gpu_compositing: z.string()}),
  x11: z.boolean(),
  wayland: z.object({attached: z.boolean()})
});
const measurement = z.object({
  expected: size,
  viewport: size,
  measuredBacking: z.boolean(),
  imageNative: z.boolean().nullable()
});
const strings = z.array(z.string());
const fixtureHash = z.literal(digest(grid));
export const terminal = z.object({
  requested: z.object({renderer: z.string(), args: strings}),
  window: display,
  pane: z.object({renderer: z.string(), dpr: positive, drawingBuffers: z.array(size)}),
  physical: size,
  fixture: z.object({sha256: fixtureHash}),
  frames: z.array(sha).length(3),
  deviations: z.array(count).length(2),
  tolerance: count,
  host: size.extend({sha256: sha}).nullable(),
  control: z.object({changed: count, rejected: z.boolean()}).nullable(),
  cells: sha,
  scale: measurement.optional()
});
export type Terminal = z.infer<typeof terminal>;

const cell = z.array(z.unknown());
const row = z.looseObject({wrapped: z.boolean(), text: z.string(), cells: z.array(cell)});
const write = z.object({data: z.string(), lag: z.number().nonnegative()});
const zero = z.literal(0);
const nine = z.literal(9);
const thirteen = z.literal(13);
const cursor = z.tuple([nine, thirteen]);
const snapshot = z.object({
  columns: z.literal(geometry.columns),
  rows: z.literal(geometry.rows),
  lines: z.array(row),
  buffer: z.literal('normal'),
  cursor: cursor,
  scrollback: z.literal(0),
  writes: z.array(write).nonempty()
});

/** Example: verifyCells(state, report.cells) checks PTY bytes even if the visible glyphs are identical. */
export function verifyCells(state: unknown, expected: string) {
  const parsed = snapshot.parse(state);
  assertGrid(parsed.lines);
  if (fingerprint(parsed, '').cells !== expected) throw new Error('Cell digest mismatch');
  const bytes = Buffer.from(parsed.writes.map(({data}) => data).join(''));
  if (!bytes.equals(grid)) throw new Error('Wrong delivered bytes');
  return normalizedCellDigest(parsed.lines);
}

const negative = z.object({changed: count, strength: positive, accepted: z.literal(false)});
export const chrome = z.object({
  scale: z.string().optional(),
  window: display,
  setup: z.enum(['rpc', 'shortcuts']),
  title: z.object({
    fixture: sha,
    physical: size,
    sha256: sha,
    tolerance: count,
    edges: z.array(positive).length(3),
    blur: negative,
    enlarged: negative.nullable()
  })
});

const telemetry = z.object({
  selection: z.literal('HIDPI-END'),
  range: z.object({
    start: z.object({x: zero, y: thirteen}),
    end: z.object({x: nine, y: thirteen})
  }),
  dpr: z.array(positive).nonempty(),
  frames: positive,
  longestFrameMs: z.number().nonnegative()
});

export const cycle = z.object({
  selectionPreserved: z.literal(true),
  control: z.object({changed: count, stale: count}),
  steps: z.array(z.object({hash: sha, telemetry, measured: measurement})).length(5)
});

const memory = z.tuple([z.string(), count]);
export const step = z.object({
  state: z.object({cells: sha, cursor: cursor, scrollback: z.literal(0)}),
  runtime: z.object({zoom: positive, memoryKiB: z.array(memory).nonempty()}),
  hash: sha,
  tolerance: count,
  telemetry
});

/** Example: a 125% crop can differ by one physical pixel through fractional rounding. */
export function checkSize(window: z.infer<typeof display>, actual: z.infer<typeof size>, percent: number) {
  const factor = percent / 100;
  if (window.scaleFactor !== factor) throw new Error('Requested and negotiated scales differ');
  const [width, height] = window.contentSize;
  const tolerance = Number.isInteger(factor) ? 0 : 1;
  if (Math.abs(actual.width - width * factor) > tolerance || Math.abs(actual.height - height * factor) > tolerance)
    throw new Error('Display geometry mismatch');
}

function accelerationGaps(request: Trial, report: Terminal) {
  const gaps: string[] = [];
  const {args} = report.requested;
  if (args.some((arg) => arg.startsWith('--force-device-scale-factor'))) gaps.push('forced scale');
  if (args.some((arg) => arg.includes('swiftshader') || arg === '--disable-gpu')) gaps.push('software control');
  if (request.gpu !== 'hardware' || report.window.gpu.gpu_compositing !== 'enabled') gaps.push('GPU unverified');
  return gaps;
}

function missingEvidence(request: Trial, report: Terminal) {
  const gaps: string[] = [];
  if (!report.scale?.imageNative) gaps.push('image layer not qualified');
  if (!request.hostCrop || !report.host) gaps.push('missing host pair');
  if (!request.chrome) gaps.push('missing chrome');
  if (request.percent === 200 && !report.control) gaps.push('missing enlarged control');
  return gaps;
}

/** Example: a forced 2× X11 run is supporting evidence even with a matching backing buffer. */
export function limitations(request: Trial, report: Terminal) {
  const gaps: string[] = [];
  if (request.display !== 'native') gaps.push(request.display);
  if (!request.version.startsWith('6.')) gaps.push('legacy runtime');
  return [...gaps, ...accelerationGaps(request, report), ...missingEvidence(request, report)];
}

/** Example: checkControl(report) rejects an enlarged frame inside the calibrated tolerance. */
export function checkControl(report: Terminal) {
  if (Math.max(...report.deviations) !== report.tolerance) throw new Error('Uncalibrated raster tolerance');
  if (!report.control) return;
  if (!report.control.rejected || report.control.changed <= report.tolerance)
    throw new Error('Accepted an enlarged control');
}

export type ChromeObservation = {
  backend: string;
  electron: string;
  forced: boolean;
  setup: 'rpc' | 'shortcuts';
  enlarged: number | undefined;
};

/** Example: chromeGaps(controls,window,200) checks both package versions and scale controls. */
export function chromeGaps(controls: ChromeObservation | null, window: Terminal['window'], percent: number) {
  if (!controls) return [];
  const gaps: string[] = [];
  if (controls.backend !== window.backend) throw new Error('Chrome backend mismatch');
  if (controls.electron !== window.versions.electron) throw new Error('Electron version mismatch');
  if (controls.forced) gaps.push('forced chrome scale');
  if (percent === 200 && !controls.enlarged) gaps.push('missing enlarged chrome control');
  if (controls.setup === 'rpc') gaps.push('keyboard interaction unverified');
  return gaps;
}
