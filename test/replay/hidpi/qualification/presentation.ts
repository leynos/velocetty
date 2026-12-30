/** @file Compare an operator-approved synthetic host crop against unscaled Electron pixels. */
import {chromium} from 'playwright';
import type {z} from 'zod';
import type {crop} from './matrix';

type Crop = z.infer<typeof crop>;
type Frame = {bytes: Buffer; width: number; height: number};

const frame = ({bytes, width, height}: Frame) => ({source: bytes.toString('base64'), width, height});

type Source = {image: ReturnType<typeof frame>; x: number; y: number; area: Crop};

function source(input: Frame, x: number, y: number, area: Crop): Source {
  if (x + area.width > input.width || y + area.height > input.height) throw new Error('Crop outside frame');
  return {image: frame(input), x, y, area};
}

// Playwright serializes this function separately so pixel arrays stay in Chromium.
async function decodeRegion({image, x, y, area}: Source) {
  const {width, height} = area;
  const binary = Uint8Array.from(atob(image.source), (character) => character.codePointAt(0) ?? 0);
  const bitmap = await createImageBitmap(new Blob([binary], {type: 'image/png'}), {
    colorSpaceConversion: 'none'
  });
  if (bitmap.width !== image.width || bitmap.height !== image.height) throw new Error('Wrong PNG geometry');

  const context = new OffscreenCanvas(width, height).getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.drawImage(bitmap, -x, -y);
  bitmap.close();
  return context.getImageData(0, 0, width, height).data;
}

/** Example: measureCrop(pagePair, area) never stretches, aligns or searches for a matching patch. */
export async function measureCrop(pair: {app: Frame; host: Frame}, area: Crop) {
  const result = await compareFrames(pair, area);
  const {app} = pair;
  // Reject featureless regions and tiny matches. The crop must cover most of the grid.
  if (result.pixels < (app.width * app.height) / 2 || result.edges < area.width)
    throw new Error('Insufficient glyph coverage');
  if (result.changed !== 0) throw new Error('Host crop differs from native pixels');
  return result;
}

async function compareFrames(pair: {app: Frame; host: Frame}, area: Crop) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();

    const a = await page.evaluateHandle(decodeRegion, source(pair.app, area.appX, area.appY, area));
    const b = await page.evaluateHandle(decodeRegion, source(pair.host, area.hostX, area.hostY, area));
    return await page.evaluate(
      ({a, b, area}) => {
        const {width, height} = area;
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes the browser callback.
        const rgb = (pixels: Uint8ClampedArray, i: number) => pixels[i] * 65_536 + pixels[i + 1] * 256 + pixels[i + 2];
        let changed = 0;
        let edges = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (rgb(a, i) !== rgb(b, i)) changed++;
          if (i % (width * 4) && rgb(a, i) !== rgb(a, i - 4)) edges++;
        }
        return {changed, edges, pixels: width * height};
      },
      {a, b, area}
    );
  } finally {
    await browser.close();
  }
}
