/** @file Check the same synthetic tab crop across repeated application frames and deliberate damage. */
import {changedPixels, type Pixels} from './raster';

type Rectangle = {x: number; y: number; width: number; height: number};

/** Example: physicalCrop(box, 1.5) rounds opposite edges once, keeping adjacent CSS boxes adjacent. */
export function physicalCrop({x, y, width, height}: Rectangle, dpr: number): Rectangle {
  const left = Math.round(x * dpr);
  const top = Math.round(y * dpr);
  return {x: left, y: top, width: Math.round((x + width) * dpr) - left, height: Math.round((y + height) * dpr) - top};
}

function assertRectangle(box: Rectangle) {
  const {x, y, width, height} = box;
  if (![x, y, width, height].every((value) => Number.isSafeInteger(value)))
    throw new Error('Fractional pixel rectangle');
  if (Math.min(x, y) < 0 || Math.min(width, height) < 1) throw new Error('Invalid pixel rectangle');
}

/** Example: crop(frame, box) rejects clipping instead of silently resizing a reference. */
export function crop(frame: Pixels, box: Rectangle): Pixels {
  assertRectangle(box);
  const {x, y, width, height} = box;
  if (frame.data.length !== frame.width * frame.height * 4) throw new Error('Invalid source raster');
  if (x + width > frame.width || y + height > frame.height) throw new Error('Clipped chrome crop');
  const data = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = ((row + y) * frame.width + x) * 4;
    frame.data.copy(data, row * width * 4, start, start + width * 4);
  }
  return {data, width, height};
}

// Weight stronger changes more heavily. A soft gradient spreads the same contrast
// across more neighbours, reducing this score. Compare only like-for-like text.
/** Example: edgeStrength(title) measures the contrast of an archived title crop. */
export function edgeStrength({width, height, data}: Pixels) {
  let contrast = 0;
  let energy = 0;
  const sample = (a: number, b: number) => {
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(data[a + channel] - data[b + channel]);
      contrast += delta;
      energy += delta * delta;
    }
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (x) sample(at, at - 4);
      if (y) sample(at, at - width * 4);
    }
  }
  if (!contrast) throw new Error('Missing tab title edges');
  return energy / contrast;
}

/** Example: checkTitleCalibration(crop, 0, pinned) rejects a consistently blurred title. */
export function checkTitleCalibration(reference: Pixels, tolerance: number, pinned?: Pixels) {
  if (pinned && changedPixels(pinned, reference) !== 0) throw new Error('Frame differs from pinned title');
  if (tolerance > reference.width * reference.height * 0.001) throw new Error('Unstable title crop');
}

/** Example: calibrateTitle([a,b,c]) measures noise before checking a deliberately blurred title. */
export function calibrateTitle(frames: readonly [Pixels, Pixels, Pixels], pinned?: Pixels) {
  const [reference, b, c] = frames;
  const tolerance = Math.max(changedPixels(reference, b), changedPixels(reference, c));
  const edges = frames.map((frame) => edgeStrength(frame));
  const minimum = Math.min(...edges);
  checkTitleCalibration(reference, tolerance, pinned);
  return {
    tolerance,
    edges,
    compare(candidate: Pixels) {
      const changed = changedPixels(reference, candidate);
      const strength = edgeStrength(candidate);
      return {changed, strength, accepted: changed <= tolerance && strength >= minimum};
    }
  };
}
