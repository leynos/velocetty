/**
 * @file Inflate and unfilter RGB and RGBA scanlines from a Chromium PNG capture.
 * It turns compressed IDAT data and the validated `PngHeader` from
 * `rapid-png-container.ts` into normalised pixels. `rapid-png.ts` composes this
 * step with chunk and header validation for the glyph checks in `rapid-image.ts`.
 */
import {inflateSync} from 'node:zlib';

export type PngHeader = {width: number; height: number; channels: number};
export type DecodedPng = PngHeader & {pixels: Buffer};

function paeth(left: number, above: number, upperLeft: number) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  if (aboveDistance <= upperLeftDistance) return above;
  return upperLeft;
}

function filterPredictor(filter: number, left: number, above: number, upperLeft: number) {
  switch (filter) {
    case 0: {
      return 0;
    }
    case 1: {
      return left;
    }
    case 2: {
      return above;
    }
    case 3: {
      return Math.floor((left + above) / 2);
    }
    case 4: {
      return paeth(left, above, upperLeft);
    }
    default: {
      throw new Error(`Unsupported PNG row filter: ${filter}`);
    }
  }
}

function unfilterRow({
  filter,
  source,
  target,
  prior,
  channels
}: {
  filter: number;
  source: Buffer;
  target: Buffer;
  prior: Buffer;
  channels: number;
}) {
  for (let index = 0; index < source.length; index++) {
    const left = index >= channels ? (target[index - channels] ?? 0) : 0;
    const above = prior[index] ?? 0;
    const upperLeft = index >= channels ? (prior[index - channels] ?? 0) : 0;
    target[index] = ((source[index] ?? 0) + filterPredictor(filter, left, above, upperLeft)) & 255;
  }
}

function decodeRows(header: PngHeader, inflated: Buffer) {
  const rowBytes = header.width * header.channels;
  const pixels = Buffer.alloc(header.height * rowBytes);
  let prior = Buffer.alloc(rowBytes);
  for (let row = 0; row < header.height; row++) {
    const inputOffset = row * (rowBytes + 1);
    const outputOffset = row * rowBytes;
    const current = pixels.subarray(outputOffset, outputOffset + rowBytes);
    unfilterRow({
      filter: inflated[inputOffset] ?? -1,
      source: inflated.subarray(inputOffset + 1, inputOffset + rowBytes + 1),
      target: current,
      prior,
      channels: header.channels
    });
    prior = current;
  }
  return pixels;
}

/** Example: decodePngPixels expands compressed filtered scanlines into RGB bytes. */
export function decodePngPixels(header: PngHeader, compressedPixels: Buffer): DecodedPng {
  const rowBytes = header.width * header.channels;
  const expectedBytes = header.height * (rowBytes + 1);
  if (!Number.isSafeInteger(expectedBytes)) throw new Error('PNG terminal capture is too large');
  const inflated = inflateSync(compressedPixels);
  if (inflated.length !== expectedBytes) throw new Error('Unexpected PNG scanline length');
  return {...header, pixels: decodeRows(header, inflated)};
}
