/**
 * @file Exercise the three production Term paths that can change the terminal grid.
 * The xterm double clears selections synchronously when the row count changes.
 */
import {expect, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

function terminalDouble() {
  const text = 'READY';
  const line = {isWrapped: false, translateToString: () => text};
  const range = {start: {x: 0, y: 0}, end: {x: 5, y: 0}};
  let selection = text;
  const terminal = {
    options: {},
    loadAddon: () => {},
    rows: 15,
    cols: 20,
    buffer: {active: {type: 'normal', length: 1, baseY: 0, cursorY: 0, getLine: () => line}},
    getSelectionPosition: () => (selection ? range : undefined),
    getSelection: () => selection,
    hasSelection: () => Boolean(selection),
    clearSelection: () => {
      selection = '';
    },
    registerMarker: () => ({line: 0, dispose: () => {}}),
    resize: (cols: number, rows: number) => {
      terminal.cols = cols;
      terminal.rows = rows;
      selection = '';
    },
    select: (x: number, y: number, length: number) => {
      expect([x, y, length]).toEqual([0, 0, text.length]);
      selection = text.slice(x, x + length);
    }
  };
  return terminal;
}

type FakeTerminal = ReturnType<typeof terminalDouble>;
type FitAddon = {fit(): void};
type Pane = {
  props: {term: FakeTerminal; fitAddon: FitAddon};
  term: FakeTerminal;
  termWrapperRef: HTMLElement;
  fitAddon: FitAddon;
  syncRendererForVisibility(): void;
  initializeTerminal(): void;
  fitResize(): void;
  resize(size: {cols: number; rows: number}): void;
};

const operations = {
  initializeTerminal: (pane: Pane) => pane.initializeTerminal(),
  fitResize: (pane: Pane) => pane.fitResize(),
  resize: (pane: Pane) => pane.resize({cols: 20, rows: 13})
};

for (const [name, changeGrid] of Object.entries(operations)) {
  test(`Term.${name} restores the stable selection after a row-count change`, () =>
    withTermTestHarness(({createTermInstance}) => {
      const pane = createTermInstance<Pane>(name);
      const term = terminalDouble();
      const fitAddon = {fit: () => term.resize(20, 13)};
      pane.props = {term, fitAddon};
      pane.term = term;
      pane.termWrapperRef = document.createElement('div');
      pane.fitAddon = fitAddon;
      pane.syncRendererForVisibility = () => {};
      const before = term.getSelectionPosition();
      changeGrid(pane);
      expect(term.rows).toBe(13);
      expect(term.getSelection()).toBe('READY');
      expect(term.getSelectionPosition()).toEqual(before);
    }));
}
