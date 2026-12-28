/** @file Test the terminal text surface for exact 2× bitmap replication independently of the window chrome. */
import {geometry} from './grid';
import {changedPixels, type Pixels} from './raster';

type Pane = {dpr: number; terminal: {x: number; y: number; width: number; height: number}};
type Area = {left: number; right: number; top: number; bottom: number};

/** Example: exclude the SIXEL on row ten and keep the first eight text rows. */
function textArea({dpr, terminal}: Pane, frame: Pixels): Area {
  const left = Math.ceil(terminal.x * dpr);
  const top = Math.ceil(terminal.y * dpr);
  const right = Math.floor((terminal.x + terminal.width) * dpr);
  const bottom = Math.floor((terminal.y + terminal.height * (8 / geometry.rows)) * dpr);
  const valid = left >= 0 && top >= 0 && right <= frame.width && bottom <= frame.height;
  const shortestSide = Math.min(right - left, bottom - top);
  if (!valid || shortestSide < 4) throw new Error('Invalid text surface');
  return {left, top, right, bottom};
}

function crop(frame: Pixels, {left, top, right, bottom}: Area): Pixels {
  const width = right - left;
  const height = bottom - top;
  const data = Buffer.alloc(width * height * 4);
  for (let y = top; y < bottom; y++) {
    const offset = (y * frame.width + left) * 4;
    frame.data.copy(data, (y - top) * width * 4, offset, offset + width * 4);
  }
  return {width, height, data};
}

function mixedBlocks({data, width, height}: Pixels, xStart: number, yStart: number) {
  let mixed = 0;
  for (let y = yStart; y + 1 < height; y += 2) {
    for (let x = xStart; x + 1 < width; x += 2) {
      const top = (y * width + x) * 4;
      const bottom = top + width * 4;
      const topPair = data.readUInt32LE(top) === data.readUInt32LE(top + 4);
      const bottomPair = data.readUInt32LE(bottom) === data.readUInt32LE(bottom + 4);
      const sameRows = data.readUInt32LE(top) === data.readUInt32LE(bottom);
      const uniform = topPair && bottomPair && sameRows;
      if (!uniform) mixed++;
    }
  }
  return mixed;
}

/**
 * A shifted nearest-neighbour enlargement still has one uniform block alignment.
 * Example: moving a doubled terminal by one pixel leaves the minimum at zero.
 */
function minimumMixedBlocks(frame: Pixels) {
  return Math.min(...[0, 1].flatMap((x) => [0, 1].map((y) => mixedBlocks(frame, x, y))));
}

/** Example: a doubled terminal under newly painted chrome still yields a zero score. */
export function compareText(frame: Pixels, enlarged: Pixels, pane: Pane) {
  const area = textArea(pane, frame);
  const text = crop(frame, area);
  const control = crop(enlarged, area);
  const mixed = minimumMixedBlocks(text);
  if (minimumMixedBlocks(control) !== 0) throw new Error('Invalid enlargement control');
  const bands = Array.from({length: 4}, (_, index) =>
    minimumMixedBlocks(
      crop(text, {
        left: 0,
        right: text.width,
        top: Math.floor((index * text.height) / 4),
        bottom: Math.floor(((index + 1) * text.height) / 4)
      })
    )
  );
  return {area, changed: changedPixels(text, control), mixed, bands};
}
