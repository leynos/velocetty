/** @file Compare settled tab typography with independently damaged native-size crops. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {inspectWindow} from './display';
import {captureFrame} from './frame';
import {decodeInApp} from './codec';
import {digest, doubled, type Pixels} from './raster';
import {encode, geometry, snapshot, type Surfaces} from './chrome-surfaces';
import {calibrateTitle, crop, physicalCrop} from './chrome-raster';

export const tab = 'header li:first-child span[title]';

type Display = Awaited<ReturnType<typeof inspectWindow>>;

type TitleTrial = Surfaces & {
  display: Display;
  fixtureId: string;
  reference?: string;
};

async function enlargedTitle({app, save, display, fixtureId}: TitleTrial, reference: string) {
  const versions = z.object({electron: z.literal(display.versions.electron)});
  const schema = z.object({
    window: z.object({
      scaleFactor: z.literal(1),
      zoom: z.literal(display.zoom),
      versions
    }),
    title: z.object({
      sha256: z.string(),
      fixture: z.literal(fixtureId)
    })
  });
  const info: unknown = JSON.parse(await readFile(path.join(reference, 'report.json'), 'utf8'));
  const png = await readFile(path.join(reference, 'title.png'));
  if (schema.parse(info).title.sha256 !== digest(png)) throw new Error('Mismatched title reference');
  const image = doubled(await decodeInApp(app, png));
  await save('enlarged-title.png', await encode(app, image));
  return image;
}

// The window manager can round a fractional origin to the next logical pixel.
function matchesContent(frame: Pixels, {scaleFactor, contentSize}: Display) {
  const [width, height] = contentSize;
  const tolerance = Number.isInteger(scaleFactor) ? 0 : 1;
  const logicalError = Math.max(Math.abs(width - 900), Math.abs(height - 600));
  const pixelError = Math.max(
    Math.abs(frame.width - width * scaleFactor),
    Math.abs(frame.height - height * scaleFactor)
  );
  return logicalError <= tolerance && pixelError <= tolerance;
}

type Calibration = ReturnType<typeof calibrateTitle>;

async function blurControl({app, page, save}: Surfaces, capture: () => Promise<Pixels>, check: Calibration) {
  const label = page.locator(tab).first();
  const original = await label.getAttribute('style');
  await label.evaluate((node) => node.setAttribute('style', 'filter: blur(1px); transform: translateX(0.4px)'));
  let blurred: Pixels;
  try {
    blurred = await capture();
  } finally {
    await label.evaluate((node, before) => {
      if (before === null) node.removeAttribute('style');
      else node.setAttribute('style', before);
    }, original);
  }
  await save('blurred-title.png', await encode(app, blurred));
  const blur = check.compare(blurred);
  if (blur.accepted || blur.strength >= Math.min(...check.edges)) throw new Error('Missed blur control');
  if (!check.compare(await capture()).accepted) throw new Error('Title did not recover after blur');
  return blur;
}

async function enlargementControl(trial: TitleTrial, check: Calibration) {
  const {display, reference: source} = trial;
  if (source && display.scaleFactor !== 2) throw new Error('Enlargement needs a 2× capture');
  const enlarged = source ? check.compare(await enlargedTitle(trial, source)) : null;
  if (enlarged?.accepted) throw new Error('Missed enlargement control');
  return enlarged;
}

function assertDisplayScale(dpr: number, {scaleFactor, zoom}: Display) {
  if (Math.abs(dpr - scaleFactor * zoom) > 0.01) throw new Error('Inconsistent display scale and zoom');
}

// Repeated frames alone would accept a consistently blurred build.
async function pinnedTitle({app, display, fixtureId}: TitleTrial) {
  if (display.scaleFactor !== 2) return;
  const png = await readFile(new URL('../../../docs/evidence/hidpi-chrome/title.png', import.meta.url));
  const reference = z.object({
    electron: z.literal('45.2.1'),
    zoom: z.literal(1.2),
    fixture: z.literal('199e617fa834a9ef2bc75e04fac656cb70cc1446fc8740ac2a7a5e4324f056f5'),
    sha256: z.literal('bec49b4fc9f0c4099b9aac1f2247c8af00c93f0257ab4c89e39ff58941383555')
  });
  reference.parse({electron: display.versions.electron, zoom: display.zoom, fixture: fixtureId, sha256: digest(png)});
  return decodeInApp(app, png);
}

const titleStyle = z.object({
  size: z.literal('12px'),
  font: z.string().includes('DejaVu Sans'),
  ancestors: z.array(z.unknown()).length(0)
});

/** For example, a stable 13px label fails even without a pinned image at that scale. */
export function assertTitleStyle(sample: Pick<Awaited<ReturnType<typeof geometry>>, 'font' | 'size' | 'ancestors'>) {
  titleStyle.parse(sample);
}

/**
 * Compare the first inactive tab label with deliberate damage.
 * Example: titleCheck(trial) also checks a doubled reference when supplied.
 */
export async function titleCheck(trial: TitleTrial) {
  const {app, page, save, display, fixtureId} = trial;
  const factor = display.scaleFactor;
  const sample = await geometry(page, tab);
  assertTitleStyle(sample);
  assertDisplayScale(sample.dpr, display);
  // Fixed logical crop inside the first 900 × 600 tab avoids platform-dependent border rounding.
  const area = physicalCrop({x: 72, y: 48, width: 280, height: 28}, factor);
  const first = await snapshot(trial, 'tabs');
  if (!matchesContent(first, display)) throw new Error(`Unexpected content raster ${first.width}x${first.height}`);
  const reference = crop(first, area);
  const png = await encode(app, reference);
  await save('title.png', png);
  const capture = async () => crop(await decodeInApp(app, await captureFrame(app, page)), area);
  const pinned = await pinnedTitle(trial);
  const check = calibrateTitle([reference, await capture(), await capture()], pinned);
  const blur = await blurControl(trial, capture, check);
  const enlarged = await enlargementControl(trial, check);
  return {
    physical: {width: first.width, height: first.height},
    sample,
    area,
    fixture: fixtureId,
    sha256: digest(png),
    pinnedReference: Boolean(pinned),
    tolerance: check.tolerance,
    edges: check.edges,
    blur,
    enlarged
  };
}
