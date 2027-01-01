/**
 * @file Validate Chromium PNG chunks and collect the header and compressed scanlines.
 * This keeps container checks separate from pixel reconstruction so
 * `decodeRapidPng` can reject incomplete screenshots before inflation. It
 * delegates IHDR parsing to `rapid-png-header.ts` and returns the parts that
 * `rapid-png.ts` passes to `rapid-png-pixels.ts`.
 */
import {readRapidPngHeader} from './rapid-png-header';
import type {PngHeader} from './rapid-png-pixels';

export type PngParts = {header: PngHeader; compressedPixels: Buffer};
type PngChunk = {type: string; data: Buffer; nextOffset: number};
type MutablePngParts = {header: PngHeader | null; imageData: Buffer[]; hasEnd: boolean};

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function hasPngSignature(image: Buffer) {
  return image.length >= pngSignature.length && image.subarray(0, pngSignature.length).equals(pngSignature);
}

function readChunk(image: Buffer, offset: number): PngChunk {
  const length = image.readUInt32BE(offset);
  const type = image.toString('ascii', offset + 4, offset + 8);
  const dataStart = offset + 8;
  const dataEnd = dataStart + length;
  if (dataEnd + 4 > image.length) throw new Error('Truncated PNG chunk');
  return {type, data: image.subarray(dataStart, dataEnd), nextOffset: dataEnd + 4};
}

function collectChunk(parts: MutablePngParts, chunk: PngChunk) {
  switch (chunk.type) {
    case 'IHDR': {
      if (parts.header) throw new Error('Invalid PNG header');
      parts.header = readRapidPngHeader(chunk.data);
      return false;
    }
    case 'IDAT': {
      parts.imageData.push(chunk.data);
      return false;
    }
    case 'IEND': {
      parts.hasEnd = true;
      return true;
    }
    default: {
      return false;
    }
  }
}

function isCompletePng(parts: MutablePngParts) {
  return (
    parts.header !== null &&
    parts.header.width > 0 &&
    parts.header.height > 0 &&
    parts.imageData.length > 0 &&
    parts.hasEnd
  );
}

/** Example: readRapidPngParts returns validated dimensions and compressed scanlines. */
export function readRapidPngParts(image: Buffer): PngParts {
  if (!hasPngSignature(image)) throw new Error('Expected a PNG terminal capture');
  const parts: MutablePngParts = {header: null, imageData: [], hasEnd: false};
  for (let offset = pngSignature.length; offset + 12 <= image.length; ) {
    const chunk = readChunk(image, offset);
    if (collectChunk(parts, chunk)) break;
    offset = chunk.nextOffset;
  }
  if (!isCompletePng(parts) || !parts.header) throw new Error('Incomplete PNG terminal capture');
  return {header: parts.header, compressedPixels: Buffer.concat(parts.imageData)};
}
