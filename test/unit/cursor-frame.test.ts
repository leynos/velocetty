/** @file Check zoom, scrollback and pending wrap against xterm's public cursor geometry. */
import {afterEach, afterAll, expect, test} from 'bun:test';
import {cursorFrame} from '../../lib/components/cursor-frame';
import {setupHappyDom} from '../testUtils/happy-dom';

const dispose = await setupHappyDom();
afterAll(dispose);

const mounted = new Set<HTMLElement>();
afterEach(() => {
  for (const element of mounted) element.remove();
  mounted.clear();
});

function fixture(zoom = 1) {
  const element = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'xterm-screen';
  grid.getBoundingClientRect = () => new globalThis.window.DOMRect(20, 40, 820 * zoom, 480 * zoom);
  element.append(grid);
  document.body.append(element);
  mounted.add(element);
  const buffer = {active: {cursorX: 2, cursorY: 3, baseY: 15, viewportY: 15}};
  return {element, cols: 80, rows: 24, buffer};
}

for (const zoom of [0.75, 1, 1.25, 2]) {
  test(`measure the grid at zoom ${zoom}`, () => {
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

test('a pending wrap stays on the last cell until xterm advances to the next line', () => {
  const terminal = fixture();
  terminal.buffer.active.cursorX = terminal.cols;
  expect(cursorFrame(terminal)).toMatchObject({col: 79, x: 809.75, row: 3});
  Object.assign(terminal.buffer.active, {cursorX: 0, cursorY: 4});
  expect(cursorFrame(terminal)).toMatchObject({col: 0, x: 0, row: 4});
});

test('scrollback distinguishes the last visible row from the first invisible row', () => {
  const terminal = fixture();
  Object.assign(terminal.buffer.active, {cursorY: 20, viewportY: 12});
  expect(cursorFrame(terminal)).toMatchObject({row: 23, y: 460});
  terminal.buffer.active.viewportY--;
  expect(cursorFrame(terminal)).toBeUndefined();
});

test('skip detached, hidden or empty grids even if the last measured rectangle is still available', () => {
  const terminal = fixture();
  expect(cursorFrame(fixture(0))).toBeUndefined();
  expect(cursorFrame({...terminal, cols: 0})).toBeUndefined();
  expect(cursorFrame({...terminal, rows: 0})).toBeUndefined();
  expect(cursorFrame({...terminal, element: undefined})).toBeUndefined();
  terminal.element.remove();
  expect(cursorFrame(terminal)).toBeUndefined();
});
