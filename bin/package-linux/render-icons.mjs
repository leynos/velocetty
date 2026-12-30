/**
 * @file Render the selected macOS icon source as Linux desktop PNGs.
 * Electron's native image API supplies the three sizes absent from ICNS; the
 * other six PNG chunks are copied byte-for-byte from the selected ICNS file.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {app, nativeImage} from 'electron';

const sourceSizes = new Map([
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic14', 512],
  ['ic10', 1024]
]);
const sizes = [16, 32, 48, 64, 96, 128, 256, 512, 1024];
const resizeSources = new Map([
  [16, 32],
  [48, 64],
  [96, 128]
]);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function verifyHeader(contents) {
  const message = 'Expected a complete ICNS icon file';
  assert.ok(contents.length >= 8, message);
  assert.equal(contents.subarray(0, 4).toString('ascii'), 'icns', message);
  assert.equal(contents.readUInt32BE(4), contents.length, message);
}

function* iconChunks(contents) {
  verifyHeader(contents);
  let offset = 8;
  while (offset < contents.length) {
    assert.ok(offset + 8 <= contents.length, 'Truncated ICNS chunk header');
    const type = contents.subarray(offset, offset + 4).toString('ascii');
    const length = contents.readUInt32BE(offset + 4);
    const end = offset + length;
    assert.ok(length >= 8 && end <= contents.length, `Invalid ICNS chunk length for ${type}`);

    yield {type, payload: contents.subarray(offset + 8, end)};
    offset = end;
  }
}

function checkedPng(type, png, size) {
  const invalid = `Expected a PNG payload in the ${type} ICNS chunk`;
  assert.ok(png.length >= 24, invalid);
  assert.ok(png.subarray(0, pngSignature.length).equals(pngSignature), invalid);
  const dimensions = `Expected ${size}x${size} in the ${type} ICNS chunk`;
  assert.equal(png.readUInt32BE(16), size, dimensions);
  assert.equal(png.readUInt32BE(20), size, dimensions);
  return png;
}

function readIcnsPngs(contents) {
  const pngs = new Map();
  for (const {type, payload} of iconChunks(contents)) {
    const size = sourceSizes.get(type);
    if (size !== undefined) pngs.set(size, checkedPng(type, payload, size));
  }
  for (const size of sourceSizes.values()) {
    assert.ok(pngs.has(size), `ICNS source is missing the ${size}x${size} PNG`);
  }
  return pngs;
}

function resizedPng(png, size) {
  const source = nativeImage.createFromBuffer(png);
  assert.ok(!source.isEmpty(), `Could not decode source icon for ${size}x${size}`);
  const resized = source.resize({width: size, height: size, quality: 'best'});
  const dimensions = resized.getSize();
  if (dimensions.width !== size || dimensions.height !== size) {
    throw new Error(`Could not resize source icon to ${size}x${size}`);
  }
  return resized.toPNG();
}

function iconPng(sourcePngs, size) {
  const sourceSize = resizeSources.get(size);
  assert.notEqual(sourceSize, undefined, `No source size is configured for ${size}x${size}`);
  const source = sourcePngs.get(sourceSize);
  assert.ok(source, `ICNS source is missing the ${sourceSize}x${sourceSize} PNG`);
  return resizedPng(source, size);
}

function renderIcons(sourcePath, outputDirectory) {
  if (!sourcePath || !outputDirectory) throw new Error('Pass an ICNS source and output directory');
  const sourcePngs = readIcnsPngs(fs.readFileSync(sourcePath));
  fs.mkdirSync(outputDirectory, {recursive: true});
  for (const size of sizes) {
    const png = sourcePngs.get(size) ?? iconPng(sourcePngs, size);
    fs.writeFileSync(path.join(outputDirectory, `icon_${size}.png`), png);
  }
}

const [sourcePath, outputDirectory] = process.argv.slice(-2);
try {
  renderIcons(sourcePath, outputDirectory);
  app.exit(0);
} catch (error) {
  console.error(error);
  app.exit(1);
}
