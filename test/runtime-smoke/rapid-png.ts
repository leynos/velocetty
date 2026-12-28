/** @file Decode a Chromium PNG capture into normalized RGB or RGBA pixels. */
import {readRapidPngParts} from './rapid-png-container';
import {decodePngPixels, type DecodedPng} from './rapid-png-pixels';

/** Example: decodeRapidPng returns normalized pixels from a Chromium PNG capture. */
export function decodeRapidPng(image: Buffer): DecodedPng {
  const {header, compressedPixels} = readRapidPngParts(image);
  return decodePngPixels(header, compressedPixels);
}
