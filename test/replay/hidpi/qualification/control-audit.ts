/** @file Recompute the display controls from the archived PNGs before accepting a trial. */
import {isDeepStrictEqual} from 'node:util';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, type Page} from 'playwright';
import {z} from 'zod';
import {edgeStrength} from '../chrome-raster';
import {controlDecision} from '../decision';
import {changedPixels, type Pixels} from '../raster';
import {proveTurnover} from '../scale';
import {compareText} from '../surface';
import type {Terminal, chrome} from './observation';

type ZoomControl = Readonly<{changed: number; stale: number}>;
type ReadPixels = (name: string) => Promise<Pixels>;
const bounds = z.object({x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive()});

/** Example: reject a stale crop copied from scale-2 even when the JSON claims a difference. */
export async function auditZoom(read: ReadPixels, reported: ZoomControl, tolerance: number) {
  const [reference, repeat, stale] = await Promise.all(
    ['scale-2.png', 'scale-4.png', 'scale-stale.png'].map((name) => read(name))
  );
  const actual = proveTurnover(reference, repeat, stale, tolerance);
  if (actual.changed !== reported.changed || actual.stale !== reported.stale)
    throw new Error('Zoom control counts differ from the archived pixels');
}

function checkDimensions(expected: Terminal['physical'], frames: readonly Pixels[]) {
  for (const {width, height} of frames) {
    if (!isDeepStrictEqual({width, height}, expected)) throw new Error('Control frame dimensions differ');
  }
}

type StaticReport = Pick<Terminal, 'control' | 'physical' | 'deviations' | 'tolerance'>;
async function auditStatic(read: ReadPixels, report: StaticReport) {
  const [first, second, third] = await Promise.all(['app-0.png', 'app-1.png', 'app-2.png'].map((name) => read(name)));
  checkDimensions(report.physical, [first, second, third]);
  const deviations = [changedPixels(first, second), changedPixels(first, third)];
  if (!isDeepStrictEqual(deviations, report.deviations) || Math.max(...deviations) !== report.tolerance)
    throw new Error('Static frame calibration differs from the archived pixels');
  return first;
}

/** Example: auditEnlargement(read, report, pane) calibrates noise even at 1×. */
export async function auditEnlargement(read: ReadPixels, report: StaticReport, pane: unknown) {
  const first = await auditStatic(read, report);
  if (!report.control) return;
  const measured = z.object({terminal: bounds, dpr: z.number().positive()}).parse(pane);
  const enlarged = await read('enlarged.png');
  checkDimensions(report.physical, [enlarged]);
  const {control} = controlDecision(report.deviations, compareText(first, enlarged, measured));
  if (!control?.rejected || !isDeepStrictEqual(control, report.control))
    throw new Error('Enlargement control differs from the archived pixels');
}

type Title = z.infer<typeof chrome>['title'];
function checkDamage(reference: Pixels, damaged: Pixels, claim: Title['blur'], tolerance: number) {
  const changed = changedPixels(reference, damaged);
  if (changed <= tolerance || changed !== claim.changed || edgeStrength(damaged) !== claim.strength)
    throw new Error('Title control differs from the archived pixels');
}

/** Example: auditTitle(read, title) rejects an unchanged or incorrectly labelled blur. */
export async function auditTitle(read: ReadPixels, title: Pick<Title, 'edges' | 'blur' | 'enlarged' | 'tolerance'>) {
  const reference = await read('title.png');
  if (edgeStrength(reference) !== title.edges[0] || title.blur.strength >= Math.min(...title.edges))
    throw new Error('Unexpected title edge strength');
  checkDamage(reference, await read('blurred-title.png'), title.blur, title.tolerance);
  if (title.enlarged) checkDamage(reference, await read('enlarged-title.png'), title.enlarged, title.tolerance);
}

// Reuse the audit browser. Encode the RGBA bytes once to avoid serializing a
// separate JSON number for every channel of a full-size display capture.
async function decode(page: Page, bytes: Buffer): Promise<Pixels> {
  const result = await page.evaluate(async (encoded) => {
    const image = await fetch('data:image/png;base64,' + encoded);
    const bitmap = await createImageBitmap(await image.blob(), {colorSpaceConversion: 'none'});
    const {width, height} = bitmap;
    const context = new OffscreenCanvas(width, height).getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const {data} = context.getImageData(0, 0, width, height);
    const chunks: string[] = [];
    const stride = 8192;
    for (let offset = 0; offset < data.length; offset += stride)
      chunks.push(String.fromCodePoint(...data.subarray(offset, offset + stride)));
    return {width, height, rgba: btoa(chunks.join(''))};
  }, bytes.toString('base64'));
  return {width: result.width, height: result.height, data: Buffer.from(result.rgba, 'base64')};
}

/** Example: withControlImages(folder, read => auditZoom(read, control, tolerance)). */
export async function withControlImages(
  folder: string,
  verify: (read: ReadPixels) => Promise<void>,
  verified = new Map<string, Buffer>()
) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await verify(async (name) => decode(page, verified.get(name) ?? (await readFile(path.join(folder, name)))));
  } finally {
    await browser.close();
  }
}
