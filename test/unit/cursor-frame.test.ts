/** @file Check zoom-sensitive cursor coordinates independently of private renderer dimensions. */
import {afterAll, expect, test} from 'bun:test';
import {cursorFrame} from '../../lib/components/cursor-frame';
import {setupHappyDom} from '../testUtils/happy-dom';
const dispose = await setupHappyDom();
afterAll(dispose);

function fixture(zoom: number) {
  const element = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'xterm-screen';
  grid.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 820 * zoom, 480 * zoom);
  element.append(grid);
  // SAFETY: This narrow fixture supplies only the active buffer cursor read by the adapter.
  const buffer = {active: {cursorX: 2, cursorY: 3}} as Parameters<typeof cursorFrame>[0]['buffer'];
  return {element, cols: 80, rows: 24, buffer};
}

for (const zoom of [0.75, 1, 1.25, 2]) {
  test('measure the grid at zoom ' + zoom, () => {
    expect(cursorFrame(fixture(zoom))).toEqual({
      col: 2,
      row: 3,
      width: 10.25 * zoom,
      height: 20 * zoom,
      x: 20.5 * zoom,
      y: 60 * zoom
    });
  });
}

test('skip callbacks while the terminal is detached or hidden', () => {
  expect(cursorFrame(fixture(0))).toBeUndefined();
  expect(cursorFrame({...fixture(1), element: undefined})).toBeUndefined();
});
