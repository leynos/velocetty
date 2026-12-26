/** @file Guards pointer-based terminal and renderer link resolution. */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import type {ILink, Terminal} from 'xterm';
import {validWebUrl} from '@shared/types/links';
import {anchorLinkTarget} from '../../lib/utils/dom-link';
import {resolveTerminalLink} from '../../lib/utils/xterm-link-hit';
import {setupHappyDom} from '../testUtils/happy-dom';

const destination = 'https://example.org/a%2Fb?q=One#L42';
let cleanupHappyDom: (() => void) | null = null;
const terminalScreens = new WeakMap<Terminal, HTMLElement>();

beforeEach(async () => {
  cleanupHappyDom = await setupHappyDom();
});

afterEach(() => {
  cleanupHappyDom?.();
  cleanupHappyDom = null;
});

type Provider = {provideLinks: (row: number, callback: (links: ILink[]) => void) => void};
type TerminalFixture = {
  providers: Provider[];
  column?: number;
  viewportY?: number;
  pointerRow?: number;
  lines?: readonly string[];
};

const fixtureTerminal = ({
  providers,
  column = 2,
  viewportY = 0,
  pointerRow = 1,
  lines = ['Build log ✓']
}: TerminalFixture): Terminal => {
  const screen = document.createElement('div');
  const cell = document.createElement('span');
  screen.append(cell);
  document.body.append(screen);
  const fixture = {
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        viewportY,
        getLine: (index: number) => {
          const text = lines.at(index);
          return text === undefined
            ? undefined
            : {translateToString: (_trim: boolean, start: number, end: number) => text.slice(start, end)};
        }
      }
    },
    _core: {
      screenElement: screen,
      _mouseService: {getCoords: () => [column, pointerRow]},
      linkifier2: {_linkProviders: providers}
    }
  };
  // SAFETY: this fixture supplies every terminal member the hit adapter reads.
  const terminal = Object.assign({} as Terminal, fixture);
  terminalScreens.set(terminal, screen);
  return terminal;
};

const link = (text: string): ILink => ({
  text,
  range: {start: {x: 1, y: 1}, end: {x: 11, y: 1}},
  activate: () => {}
});

const eventFor = (terminal: Terminal): MouseEvent => {
  const screen = terminalScreens.get(terminal);
  const cell = screen?.firstChild;
  if (!cell) throw new Error('Expected terminal cell fixture');
  const event = new globalThis.window.MouseEvent('contextmenu', {bubbles: true});
  cell.dispatchEvent(event);
  return event;
};

test('OSC 8 destination wins over a URL-shaped label and preserves visible text', () => {
  const osc = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([link(destination)])};
  const plain = {
    provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([link('https://wrong.example/')])
  };
  const terminal = fixtureTerminal({providers: [osc, plain]});
  expect(resolveTerminalLink(terminal, eventFor(terminal))).toEqual({
    kind: 'anchor',
    url: destination,
    text: 'Build log ✓'
  });
});

test('plain link hit uses the pointer row in scrollback and never the selection', () => {
  let requestedRow = 0;
  const empty = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([])};
  const plain = {
    provideLinks: (row: number, callback: (links: ILink[]) => void) => {
      requestedRow = row;
      callback([{...link(destination), range: {start: {x: 1, y: 42}, end: {x: 30, y: 42}}}]);
    }
  };
  const terminal = fixtureTerminal({providers: [empty, plain], viewportY: 41});
  expect(resolveTerminalLink(terminal, eventFor(terminal))).toEqual({kind: 'plain', url: destination});
  expect(requestedRow).toBe(42);
});

test('wrapped OSC 8 label joins its visible rows and pointer hit uses the second row', () => {
  const osc = {
    provideLinks: (_row: number, callback: (links: ILink[]) => void) =>
      callback([{...link(destination), range: {start: {x: 1, y: 1}, end: {x: 5, y: 2}}}])
  };
  const plain = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([])};
  const terminal = fixtureTerminal({providers: [osc, plain], pointerRow: 2, lines: ['Build ', 'log ✓']});
  expect(resolveTerminalLink(terminal, eventFor(terminal))).toEqual({
    kind: 'anchor',
    url: destination,
    text: 'Build log ✓'
  });
});

test('a wrapped detected URL resolves from its continuation row', () => {
  const empty = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([])};
  const plain = {
    provideLinks: (_row: number, callback: (links: ILink[]) => void) =>
      callback([{...link(destination), range: {start: {x: 1, y: 1}, end: {x: 12, y: 2}}}])
  };
  const terminal = fixtureTerminal({providers: [empty, plain], pointerRow: 2});
  expect(resolveTerminalLink(terminal, eventFor(terminal))).toEqual({kind: 'plain', url: destination});
});

test('hit resolution reads the pointed pane rather than another terminal', () => {
  const empty = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([])};
  const first = {
    provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([link('https://first.example/')])
  };
  const second = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([link(destination)])};
  fixtureTerminal({providers: [empty, first]});
  const pointedPane = fixtureTerminal({providers: [empty, second]});
  expect(resolveTerminalLink(pointedPane, eventFor(pointedPane))).toEqual({kind: 'plain', url: destination});
});

test('unknown provider layout and invalid destinations fail closed', () => {
  const terminal = fixtureTerminal({providers: []});
  expect(resolveTerminalLink(terminal, eventFor(terminal))).toBeNull();
  const unresolved = {provideLinks: () => {}};
  const plain = {provideLinks: (_row: number, callback: (links: ILink[]) => void) => callback([link(destination)])};
  const unresolvedTerminal = fixtureTerminal({providers: [unresolved, plain]});
  expect(resolveTerminalLink(unresolvedTerminal, eventFor(unresolvedTerminal))).toBeNull();
  expect(validWebUrl('file:///private')).toBeNull();
  expect(validWebUrl('https://example.org/a%2Fb?q=One#L42')).toBe(destination);
});

test('renderer anchor uses href rather than its URL-shaped label', () => {
  const anchor = document.createElement('a');
  anchor.href = destination;
  anchor.innerHTML = '<span>https://wrong.example/</span>';
  document.body.append(anchor);
  expect(anchorLinkTarget(anchor.firstChild)).toEqual({
    kind: 'anchor',
    url: destination,
    text: 'https://wrong.example/'
  });
});
