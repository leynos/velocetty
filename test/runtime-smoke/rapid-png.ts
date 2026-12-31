/**
 * @file Decode Chromium screenshots from rapid terminal replay into pixel buffers.
 * This coordinator lets `rapid-image.ts` check visible glyphs without owning
 * PNG chunk or row-filter details. It composes `readRapidPngParts` from
 * `rapid-png-container.ts` with `decodePngPixels` from `rapid-png-pixels.ts`;
 * the container delegates header validation to `rapid-png-header.ts`.
 */
import {readRapidPngParts} from './rapid-png-container';
import {decodePngPixels, type DecodedPng} from './rapid-png-pixels';

/** Example: decodeRapidPng returns normalized pixels from a Chromium PNG capture. */
export function decodeRapidPng(image: Buffer): DecodedPng {
  const {header, compressedPixels} = readRapidPngParts(image);
  return decodePngPixels(header, compressedPixels);
}
