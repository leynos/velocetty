/** @file Check that raster crops tile the captured terminal, including fractional cell sizes. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {rasterCellAreaFor} from '../replay/four-pane/raster-geometry';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const axis = fc.integer({min: 1, max: 128}).chain((count) =>
  fc.record({
    count: fc.constant(count),
    pixels: fc.integer({min: count, max: 8192}),
    position: fc.integer({min: 0, max: count - 1})
  })
);

const edge = (index: number, pixels: number, count: number) => Number((BigInt(index) * BigInt(pixels)) / BigInt(count));

test('neighbouring cells share edges without gaps or overlaps across a raster', () => {
  fc.assert(
    fc.property(axis, axis, (x, y) => {
      const dimensions = {width: x.pixels, height: y.pixels};
      const grid = {columns: x.count, rows: y.count};
      const area = (column: number, row: number) => rasterCellAreaFor({cell: {column, row}, grid, dimensions});
      const cell = area(x.position, y.position);
      expect(cell.x).toBe(edge(x.position, x.pixels, x.count));
      expect(cell.y).toBe(edge(y.position, y.pixels, y.count));
      expect(cell.x + cell.width).toBe(edge(x.position + 1, x.pixels, x.count));
      expect(cell.y + cell.height).toBe(edge(y.position + 1, y.pixels, y.count));
      expect(Object.values(cell).every((value) => Number.isInteger(value))).toBeTrue();
      expect(cell.width).toBeGreaterThan(0);
      expect(cell.height).toBeGreaterThan(0);
      expect(cell.x).toBeGreaterThanOrEqual(0);
      expect(cell.y).toBeGreaterThanOrEqual(0);
      const right = x.position + 1 === x.count ? x.pixels : area(x.position + 1, y.position).x;
      const bottom = y.position + 1 === y.count ? y.pixels : area(x.position, y.position + 1).y;
      expect(cell.x + cell.width).toBe(right);
      expect(cell.y + cell.height).toBe(bottom);
      expect(area(0, 0)).toMatchObject({x: 0, y: 0});
      const last = area(x.count - 1, y.count - 1);
      expect(last.x + last.width).toBe(x.pixels);
      expect(last.y + last.height).toBe(y.pixels);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('out-of-range rows and columns never produce crops', () => {
  fc.assert(
    fc.property(axis, axis, fc.integer({min: 1, max: 8192}), (x, y, offset) => {
      const dimensions = {width: x.pixels, height: y.pixels};
      const grid = {columns: x.count, rows: y.count};
      for (const column of [-offset, x.count + offset - 1]) {
        const cell = {column, row: y.position};
        expect(() => rasterCellAreaFor({cell, grid, dimensions})).toThrow('outside the terminal grid');
      }
      for (const row of [-offset, y.count + offset - 1]) {
        const cell = {row, column: x.position};
        expect(() => rasterCellAreaFor({cell, grid, dimensions})).toThrow('outside the terminal grid');
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
