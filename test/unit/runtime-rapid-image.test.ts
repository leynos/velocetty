/**
 * @file Verify glyph qualification against decoded terminal pixels rather than PNG hashes.
 */
import {deflateSync} from 'node:zlib';
import {describe, expect, test} from 'bun:test';
import {requireDistinctStart} from '../runtime-smoke/rapid-observation';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {readRapidPngHeader} from '../runtime-smoke/rapid-png-header';
import {readRapidPngParts} from '../runtime-smoke/rapid-png-container';
import {decodePngPixels} from '../runtime-smoke/rapid-png-pixels';
import {cellBounds, requireRapidGlyphs, type RapidGlyphLines} from '../runtime-smoke/rapid-image';
import {rapidFinalSentinel, rapidTrace, type RapidParserState} from '../runtime-smoke/rapid-trace';

const terminalGrid = {columns: 57, rows: 16, cellWidth: 3, cellHeight: 4};
const width = terminalGrid.columns * terminalGrid.cellWidth;
const height = terminalGrid.rows * terminalGrid.cellHeight;
const crcMask = 4_294_967_295;
const crcPolynomial = 3_988_292_384;
const pngFormats = {rgb: {channels: 3, colorType: 2}, rgba: {channels: 4, colorType: 6}} as const;
type PixelColor = {red: number; green: number; blue: number; alpha: number};
const zeroClipOrigin = {x: 0, y: 0};
const colors = {
  background: {red: 20, green: 20, blue: 20, alpha: 255},
  glyph: {red: 240, green: 240, blue: 240, alpha: 255},
  cursor: {red: 255, green: 20, blue: 20, alpha: 255}
} satisfies {background: PixelColor; glyph: PixelColor; cursor: PixelColor};
const defaultWorkload = rapidTrace();

function crc32(bytes: Buffer) {
  let crc = crcMask;
  for (const byte of bytes) {
    crc = (crc ^ byte) >>> 0;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? crcPolynomial : 0);
  }
  return (crc ^ crcMask) >>> 0;
}

function chunk(name: string, data: Buffer) {
  const type = Buffer.from(name, 'ascii');
  const checksumInput = Buffer.concat([type, data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(checksumInput));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, type, data, checksum]);
}

function paeth(left: number, above: number, upperLeft: number) {
  const estimate = left + above - upperLeft;
  let nearest = left;
  for (const candidate of [above, upperLeft]) {
    if (Math.abs(estimate - candidate) < Math.abs(estimate - nearest)) nearest = candidate;
  }
  return nearest;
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
    default: {
      return paeth(left, above, upperLeft);
    }
  }
}

function encodeRow(
  source: Buffer,
  prior: Buffer,
  filter: number,
  format: (typeof pngFormats)[keyof typeof pngFormats]
) {
  const encoded = Buffer.alloc(source.length + 1);
  encoded[0] = filter;
  for (let index = 0; index < source.length; index++) {
    const left = index >= format.channels ? (source[index - format.channels] ?? 0) : 0;
    const above = prior[index] ?? 0;
    const upperLeft = index >= format.channels ? (prior[index - format.channels] ?? 0) : 0;
    const predictor = filterPredictor(filter, left, above, upperLeft);
    encoded[index + 1] = ((source[index] ?? 0) - predictor) & 255;
  }
  return encoded;
}

function pngFromPixels(pixels: Buffer, format: (typeof pngFormats)[keyof typeof pngFormats]) {
  const filtered: Buffer[] = [];
  const stride = width * format.channels;
  for (let row = 0; row < height; row++) {
    const filter = row % 5;
    const source = pixels.subarray(row * stride, (row + 1) * stride);
    const prior = row === 0 ? Buffer.alloc(stride) : pixels.subarray((row - 1) * stride, row * stride);
    filtered.push(encodeRow(source, prior, filter, format));
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = format.colorType;
  const filteredData = Buffer.concat(filtered);
  const compressedData = deflateSync(filteredData);
  const chunks = [chunk('IHDR', header), chunk('IDAT', compressedData), chunk('IEND', Buffer.alloc(0))];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

function rgbPixels(rgba: Buffer) {
  const rgb = Buffer.alloc((rgba.length / 4) * 3);
  for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
    rgb[target] = rgba[source] ?? 0;
    rgb[target + 1] = rgba[source + 1] ?? 0;
    rgb[target + 2] = rgba[source + 2] ?? 0;
  }
  return rgb;
}

function pngFromRgba(pixels: Buffer) {
  return pngFromPixels(pixels, pngFormats.rgba);
}

function pngFromRgb(pixels: Buffer) {
  return pngFromPixels(rgbPixels(pixels), pngFormats.rgb);
}

function setPixel(pixels: Buffer, offset: number, color: PixelColor) {
  pixels[offset] = color.red;
  pixels[offset + 1] = color.green;
  pixels[offset + 2] = color.blue;
  pixels[offset + 3] = color.alpha;
}

type PixelGrid = {columns?: number; devicePixelRatio?: number; clipOrigin?: typeof zeroClipOrigin};

function setCellPixel(
  pixels: Buffer,
  {row, column}: {row: number; column: number},
  color: PixelColor,
  {columns = terminalGrid.columns, devicePixelRatio = 1, clipOrigin = zeroClipOrigin}: PixelGrid
) {
  const rasterOriginX = Math.floor(clipOrigin.x * (devicePixelRatio - 1));
  const rasterOriginY = Math.floor(clipOrigin.y * (devicePixelRatio - 1));
  const x = rasterOriginX + Math.floor((column * width * devicePixelRatio) / columns) + 1;
  const y = rasterOriginY + Math.floor((row * height * devicePixelRatio) / terminalGrid.rows) + 1;
  setPixel(pixels, (y * width + x) * pngFormats.rgba.channels, color);
}

function blankPixels() {
  const pixels = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) setPixel(pixels, offset, colors.background);
  return pixels;
}

function pixelsWithRapidGlyphs(grid: PixelGrid = {}, workload: RapidGlyphLines = defaultWorkload) {
  const pixels = blankPixels();
  const lines = [workload.finalLine, workload.finalSentinel];
  for (const [row, text] of lines.entries()) {
    for (const [column, character] of [...text].entries()) {
      if (character === ' ') continue;
      setCellPixel(pixels, {row, column}, colors.glyph, grid);
    }
  }
  return pixels;
}

const blankParserState: RapidParserState = {
  lines: [{text: '  \t'}, {text: ''}],
  cursor: [0, 3],
  columns: terminalGrid.columns,
  rows: terminalGrid.rows,
  buffer: 'alternate',
  scrollback: 0
};

describe('rapid image qualification', () => {
  test('requires final glyph pixels in every expected cell while blank controls stay unchanged', () => {
    const blank = blankPixels();
    const final = pixelsWithRapidGlyphs();
    for (const capture of [
      {startImage: pngFromRgba(blank), finalImage: pngFromRgba(final)},
      {startImage: pngFromRgb(blank), finalImage: pngFromRgb(final)}
    ]) {
      const start = {state: blankParserState, image: capture.startImage};
      expect(defaultWorkload.finalSentinel).toBe(rapidFinalSentinel);
      requireDistinctStart(start, capture.finalImage, defaultWorkload);
      expect(() => requireDistinctStart(start, capture.startImage, defaultWorkload)).toThrow(
        'Starting image still shows the reference'
      );
    }
  });

  test('maps glyph and blank control cells using the renderer device pixel ratio', () => {
    const devicePixelRatio = 1.2;
    const finalPixels = pixelsWithRapidGlyphs({devicePixelRatio});
    const blank = pngFromRgba(blankPixels());
    const start = {state: blankParserState, image: blank, devicePixelRatio};

    requireDistinctStart(start, pngFromRgba(finalPixels), defaultWorkload);

    const paintedControl = Buffer.from(finalPixels);
    setCellPixel(paintedControl, {row: 0, column: defaultWorkload.finalLine.length}, colors.glyph, {devicePixelRatio});
    expect(() => requireDistinctStart(start, pngFromRgba(paintedControl), defaultWorkload)).toThrow(
      'Rapid reference image changed the blank control cell at row 0, column 9'
    );

    const unscaledStart = {state: blankParserState, image: blank};
    expect(() => requireDistinctStart(unscaledStart, pngFromRgba(finalPixels), defaultWorkload)).toThrow(
      'Rapid reference image lacks glyph at row 0, column 4'
    );
  });

  test('accounts for the CSS clip origin in DPR-scaled cell raster positions', () => {
    const devicePixelRatio = 1.2;
    const clipOrigin = {x: 14, y: 80};
    const finalPixels = pixelsWithRapidGlyphs({devicePixelRatio, clipOrigin});
    const blank = pngFromRgba(blankPixels());
    const start = {state: blankParserState, image: blank, devicePixelRatio, clipOrigin};

    requireDistinctStart(start, pngFromRgba(finalPixels), defaultWorkload);

    const unshiftedStart = {state: blankParserState, image: blank, devicePixelRatio};
    expect(() => requireDistinctStart(unshiftedStart, pngFromRgba(finalPixels), defaultWorkload)).toThrow(
      'Rapid reference image lacks glyph at row 0, column 0'
    );

    const paintedControl = Buffer.from(finalPixels);
    setCellPixel(paintedControl, {row: 0, column: defaultWorkload.finalLine.length}, colors.glyph, {
      devicePixelRatio,
      clipOrigin
    });
    expect(() => requireDistinctStart(start, pngFromRgba(paintedControl), defaultWorkload)).toThrow(
      'Rapid reference image changed the blank control cell at row 0, column 9'
    );
  });

  test('fails closed when the terminal grid has no blank control cell', () => {
    const start = pngFromRgba(blankPixels());
    const columnsWithoutControl = defaultWorkload.finalSentinel.length;
    const final = pngFromRgba(pixelsWithRapidGlyphs({columns: columnsWithoutControl}));

    expect(() =>
      requireRapidGlyphs(start, final, {
        columns: columnsWithoutControl,
        rows: terminalGrid.rows,
        finalLine: defaultWorkload.finalLine,
        finalSentinel: defaultWorkload.finalSentinel
      })
    ).toThrow('Rapid terminal screenshot has no blank control cell at row 1');
  });

  test('rejects a changed PNG when only cursor-row pixels differ', () => {
    const pixels = blankPixels();
    const cursorOffset =
      ((3 * terminalGrid.cellHeight + 1) * width + 6 * terminalGrid.cellWidth + 1) * pngFormats.rgba.channels;
    setPixel(pixels, cursorOffset, colors.cursor);
    const start = {state: blankParserState, image: pngFromRgba(blankPixels())};

    expect(() => requireDistinctStart(start, pngFromRgba(pixels), defaultWorkload)).toThrow(
      'lacks glyph at row 0, column 0'
    );
  });

  test('rejects a parser start that already contains terminal text', () => {
    const start = {
      state: {...blankParserState, lines: [{text: 'REDRAW-31'}, {text: rapidFinalSentinel}]},
      image: pngFromRgba(blankPixels())
    };

    expect(() => requireDistinctStart(start, pngFromRgba(pixelsWithRapidGlyphs()), defaultWorkload)).toThrow(
      'Expected a blank starting terminal'
    );
  });

  test('rejects malformed images instead of trusting their byte digest', () => {
    const start = {state: blankParserState, image: Buffer.from('not a png')};

    expect(() => requireDistinctStart(start, Buffer.from('different bytes'), defaultWorkload)).toThrow(
      'Expected a PNG terminal capture'
    );
  });

  test('qualifies the caller supplied final line and sentinel', () => {
    const workload = {finalLine: 'CUSTOM-TRACE-LONG', finalSentinel: 'CUSTOM-FINAL'};
    const startImage = pngFromRgba(blankPixels());
    const finalImage = pngFromRgba(pixelsWithRapidGlyphs({}, workload));
    const start = {state: blankParserState, image: startImage};

    expect(() => requireDistinctStart(start, finalImage, workload)).not.toThrow();
    expect(() =>
      requireRapidGlyphs(startImage, finalImage, {
        columns: terminalGrid.columns,
        rows: terminalGrid.rows,
        finalLine: defaultWorkload.finalLine,
        finalSentinel: defaultWorkload.finalSentinel
      })
    ).toThrow('changed the blank control cell at row 0, column 9');
  });
});

test('RGB and RGBA scanlines round trip independent row filters', () => {
  const row = fc.record({bytes: fc.uint8Array({minLength: 24, maxLength: 24}), filter: fc.integer({min: 0, max: 4})});
  fc.assert(
    fc.property(
      fc.constantFrom(pngFormats.rgb, pngFormats.rgba),
      fc.array(row, {minLength: 1, maxLength: 8}),
      (format, rows) => {
        const raw = rows.map(({bytes}) => Buffer.from(bytes));
        const encoded = rows.map(({filter}, i) =>
          encodeRow(raw[i] ?? Buffer.alloc(0), raw[i - 1] ?? Buffer.alloc(24), filter, format)
        );
        const header = {width: 24 / format.channels, height: rows.length, channels: format.channels};
        const compressed = deflateSync(Buffer.concat(encoded));
        expect(decodePngPixels(header, compressed).pixels).toEqual(Buffer.concat(raw));
      }
    ),
    {numRuns: fastCheckRunCount()}
  );
});

test('only supported 8-bit truecolour encodings qualify', () => {
  const encoding = fc.tuple(
    fc.constantFrom(1, 8, 16),
    fc.constantFrom(0, 2, 3, 4, 6),
    fc.boolean(),
    fc.boolean(),
    fc.boolean()
  );
  fc.assert(
    fc.property(encoding, ([bits, type, compression, filter, interlace]) => {
      const header = Buffer.from([
        0,
        0,
        0,
        7,
        0,
        0,
        0,
        3,
        bits,
        type,
        Number(compression),
        Number(filter),
        Number(interlace)
      ]);
      const read = () => readRapidPngHeader(header);
      const trueColour = bits === 8 && [2, 6].includes(type);
      if (trueColour && !header.subarray(10).some(Boolean)) {
        expect(read()).toEqual({width: 7, height: 3, channels: type === 2 ? 3 : 4});
      } else expect(read).toThrow('Unsupported PNG');
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('truncated chunks and missing IEND cannot qualify a capture', () => {
  const image = pngFromRgba(blankPixels());
  for (const removed of [1, 12, 15]) {
    expect(() => readRapidPngParts(image.subarray(0, -removed))).toThrow();
  }
});

test('adjacent visible cells meet and contain the sampled glyph pixel', () => {
  const geometry = fc.record({
    column: fc.integer({min: 0, max: 19}),
    row: fc.integer({min: 0, max: 5}),
    scale: fc.integer({min: 100, max: 180}),
    offset: fc.integer({min: 0, max: 8})
  });
  fc.assert(
    fc.property(geometry, ({column, row, scale, offset}) => {
      const devicePixelRatio = scale / 100;
      const clipOrigin = {x: offset + 0.25, y: offset + 0.75};
      const pixels = Buffer.alloc(width * height * 4);
      const image = {pixels, width, height, channels: 4};
      const cell = {...terminalGrid, column, row};
      const bounds = cellBounds(image, cell, devicePixelRatio, clipOrigin);
      expect(bounds.right).toBe(cellBounds(image, {...cell, column: column + 1}, devicePixelRatio, clipOrigin).left);
      expect(bounds.bottom).toBe(cellBounds(image, {...cell, row: row + 1}, devicePixelRatio, clipOrigin).top);
      setCellPixel(pixels, cell, colors.glyph, {devicePixelRatio, clipOrigin});
      const index = pixels.indexOf(colors.glyph.red) / 4;
      const x = index % width;
      const y = Math.floor(index / width);
      expect(x).toBeGreaterThanOrEqual(bounds.left);
      expect(x).toBeLessThan(bounds.right);
      expect(y).toBeGreaterThanOrEqual(bounds.top);
      expect(y).toBeLessThan(bounds.bottom);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
