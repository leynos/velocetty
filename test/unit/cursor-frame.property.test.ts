/** @file Check viewport clipping and scaled cell geometry independently of the renderer. */
import {afterAll, expect, test} from 'bun:test';
import fc from 'fast-check';
import {cursorFrame} from '../../lib/components/cursor-frame';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {setupHappyDom} from '../testUtils/happy-dom';

const dispose = await setupHappyDom();
afterAll(dispose);

const dimensions = fc.record({
  cols: fc.integer({min: 1, max: 240}),
  rows: fc.integer({min: 1, max: 100}),
  zoom: fc.integer({min: 25, max: 400}),
  baseY: fc.nat(10_000),
  offset: fc.integer({min: -10, max: 50}),
  cursorY: fc.nat(100),
  cursorX: fc.integer({min: -1, max: 240})
});

test('a visible cursor is exactly one cell within the scaled viewport', () => {
  const element = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'xterm-screen';
  element.append(grid);
  document.body.append(element);
  try {
    fc.assert(
      fc.property(dimensions, ({cols, rows, zoom, baseY, offset, cursorX, cursorY}) => {
        const width = zoom * 0.1;
        const height = zoom * 0.2;
        grid.getBoundingClientRect = () => new globalThis.window.DOMRect(7, 11, cols * width, rows * height);
        const active = Object.freeze({baseY, viewportY: baseY - offset, cursorX, cursorY});
        const frame = cursorFrame({element, cols, rows, buffer: {active}});
        const row = offset + cursorY;
        const visibleRow = row >= 0 && row < rows;
        const validColumn = cursorX >= 0 && cursorX <= cols;
        if (!visibleRow || !validColumn) {
          expect(frame).toBeUndefined();
          return;
        }
        if (!frame) throw new Error('Missing visible cursor');
        const col = cursorX === cols ? cols - 1 : cursorX;
        expect(frame.col).toBe(col);
        expect(frame.row).toBe(row);
        expect(frame.width).toBeCloseTo(width);
        expect(frame.height).toBeCloseTo(height);
        expect(frame.x).toBeCloseTo(col * width);
        expect(frame.y).toBeCloseTo(row * height);
      }),
      {seed: 321_434, numRuns: fastCheckRunCount()}
    );
  } finally {
    element.remove();
  }
});
