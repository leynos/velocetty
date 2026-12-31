/** @file Exercise Term's actual cursor subscription with a controlled xterm grid and plug-in callback. */
import {expect, mock, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

const ignore = () => ({dispose() {}});

function cursorSource() {
  const element = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'xterm-screen';
  element.append(grid);
  let zoom = 1;
  grid.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 800 * zoom, 480 * zoom);
  const active = {cursorX: 80, cursorY: 20, baseY: 30, viewportY: 27};
  const listeners = new Set<() => void>();
  const scrollListeners = new Set<() => void>();
  const term = {
    element,
    cols: 80,
    rows: 24,
    buffer: {active},
    onTitleChange: ignore,
    parser: {registerOscHandler: ignore},
    onResize: ignore,
    onData: ignore,
    onBell: ignore,
    onScroll(listener: () => void) {
      scrollListeners.add(listener);
      return {dispose: () => scrollListeners.delete(listener)};
    },
    onCursorMove(listener: () => void) {
      listeners.add(listener);
      return {dispose: () => listeners.delete(listener)};
    }
  };
  return {
    term,
    searchAddon: {onDidChangeResults: ignore},
    move(scale: number) {
      zoom = scale;
      for (const notify of listeners) notify();
    },
    listeners,
    scrollListeners
  };
}

test('a plug-in receives the visible cursor cell at the current scale until Term unmounts', () =>
  withTermTestHarness(({createTermInstance}) => {
    const pane = createTermInstance<{props: object; setupTerminalEventListeners(): void; componentWillUnmount(): void}>(
      'cursor'
    );
    const {term, searchAddon, move, listeners, scrollListeners} = cursorSource();
    const onCursorMove = mock(() => {});
    Object.assign(pane.props, {onResize() {}, onCursorMove});
    Object.assign(pane, {term, searchAddon, termRef: term.element});
    document.body.append(term.element);
    try {
      pane.setupTerminalEventListeners();
      for (const scale of [0.75, 1, 1.25, 2]) {
        move(scale);
        expect(onCursorMove).toHaveBeenLastCalledWith({
          x: 790 * scale,
          y: 460 * scale,
          width: 10 * scale,
          height: 20 * scale,
          col: 79,
          row: 23
        });
      }
      term.buffer.active.viewportY--;
      move(1);
      expect(onCursorMove).toHaveBeenCalledTimes(4);
      const replacement = mock(() => {});
      Object.assign(pane, {props: {...pane.props, onCursorMove: replacement}});
      term.buffer.active.viewportY++;
      move(1);
      expect(replacement).toHaveBeenCalledTimes(1);
      term.buffer.active.viewportY++;
      for (const scroll of scrollListeners) scroll();
      expect(replacement).toHaveBeenCalledTimes(2);
      expect(replacement).toHaveBeenLastCalledWith(expect.objectContaining({row: 22, y: 440}));
      expect(onCursorMove).toHaveBeenCalledTimes(4);
    } finally {
      pane.componentWillUnmount();
    }
    expect(listeners.size).toBe(0);
    expect(scrollListeners.size).toBe(0);
  }));
