/**
 * @file Read the supported IHDR fields from Chromium's RGB and RGBA PNG captures.
 * The validated dimensions and channel count are returned as `PngHeader` for
 * `readRapidPngParts` and `decodePngPixels`, keeping format checks ahead of
 * scanline reconstruction in the `decodeRapidPng` pipeline.
 */
import type {PngHeader} from './rapid-png-pixels';

function hasSupportedBitDepthAndColor(header: Buffer) {
  return header[8] === 8 && (header[9] === 2 || header[9] === 6);
}

function hasSupportedEncoding(header: Buffer) {
  return header[10] === 0 && header[11] === 0 && header[12] === 0;
}

/** Example: readRapidPngHeader returns dimensions for 8-bit RGB or RGBA captures. */
export function readRapidPngHeader(chunk: Buffer): PngHeader {
  if (chunk.length !== 13) throw new Error('Invalid PNG header');
  if (!hasSupportedBitDepthAndColor(chunk) || !hasSupportedEncoding(chunk)) {
    throw new Error('Unsupported PNG terminal capture format');
  }
  return {
    width: chunk.readUInt32BE(0),
    height: chunk.readUInt32BE(4),
    channels: chunk[9] === 2 ? 3 : 4
  };
}
