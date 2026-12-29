/** @file Verifies pinned xterm hit resolution and renderer anchor extraction. */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import type {IBufferRange, ILink, Terminal} from 'xterm';
import xtermMetadata from 'xterm/package.json';
import {validWebUrl} from '@shared/types/links';
import {anchorLinkTarget} from '../../lib/utils/dom-link';
import {resolveTerminalLink} from '../../lib/utils/xterm-link-hit';
import {setupHappyDom} from '../testUtils/happy-dom';

const destination = 'https://example.org/a%2Fb?q=One#L42';
let cleanupHappyDom: (() => void) | null = null;
const terminalScreens = new WeakMap<Terminal, HTMLElement>();
const disposableTerminals: Terminal[] = [];

beforeEach(async () => {
  cleanupHappyDom = await setupHappyDom();
});

afterEach(() => {
  for (const terminal of disposableTerminals) terminal.dispose();
  disposableTerminals.length = 0;
  cleanupHappyDom?.();
  cleanupHappyDom = null;
});

type Provider = {provideLinks: (row: number, callback: (links: ILink[] | undefined) => void) => void};
type TestTerminalCore = {
  screenElement?: HTMLElement;
  _mouseService?: {
    getCoords: (event: MouseEvent, element: HTMLElement, cols: number, rows: number) => number[] | undefined;
  };
  linkifier2: {_linkProviders: Provider[]};
};
type TestTerminalWithCore = Terminal & {_core: TestTerminalCore};
type TerminalFixture = {
  providers: readonly unknown[];
  column?: number;
  viewportY?: number;
  pointerRow?: number;
  coords?: number[];
  lines?: readonly (string | undefined)[];
  wrappedRows?: readonly number[];
};

const oscProvider = (provideLinks: Provider['provideLinks']): Provider =>
  Object.assign({provideLinks}, {_bufferService: {}, _optionsService: {}, _oscLinkService: {}});

const webProvider = (provideLinks: Provider['provideLinks']): Provider =>
  Object.assign({provideLinks}, {_terminal: {}, _regex: {}, _handler: () => {}, _options: {}});

const terminalCore = (terminal: Terminal): TestTerminalCore => {
  // SAFETY: the real pinned xterm fixture creates `_core.linkifier2` and its provider list.
  return (terminal as TestTerminalWithCore)._core;
};

const fixtureTerminal = ({
  providers,
  column = 2,
  viewportY = 0,
  pointerRow = 1,
  coords = [column, pointerRow],
  lines = ['Build log ✓'],
  wrappedRows = []
}: TerminalFixture): Terminal => {
  const screen = document.createElement('div');
  const cell = document.createElement('span');
  screen.append(cell);
  document.body.append(screen);
  const wrapped = new Set(wrappedRows);
  const fixture = {
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        length: lines.length,
        viewportY,
        getLine: (index: number) => {
          const text = lines.at(index);
          return text === undefined
            ? undefined
            : {
                isWrapped: wrapped.has(index + 1),
                translateToString: (_trim: boolean, start: number, end: number) => text.slice(start, end)
              };
        }
      }
    },
    _core: {
      screenElement: screen,
      _mouseService: {getCoords: () => coords},
      linkifier2: {_linkProviders: providers}
    }
  };
  // SAFETY: the fixture supplies the pinned private members read by the adapter.
  const terminal = Object.assign({} as Terminal, fixture);
  terminalScreens.set(terminal, screen);
  return terminal;
};

const defaultRange: IBufferRange = {
  start: {x: 1, y: 1},
  end: {x: 11, y: 1}
};

const link = (text: string, range: IBufferRange = defaultRange): ILink => ({text, range, activate: () => {}});

const eventFor = (terminal: Terminal, insideScreen = true): MouseEvent => {
  const screen = terminalScreens.get(terminal);
  const target = insideScreen ? screen?.firstChild : document.body;
  if (!target) throw new Error('Expected terminal event fixture');
  const event = new globalThis.window.MouseEvent('contextmenu', {bubbles: true});
  target.dispatchEvent(event);
  return event;
};

const resolve = (terminal: Terminal, insideScreen = true) =>
  resolveTerminalLink(terminal, eventFor(terminal, insideScreen));

const createRealWrappedTerminal = async (): Promise<Terminal> => {
  const [{Terminal: XtermTerminal}, {WebLinksAddon}] = await Promise.all([
    import('xterm'),
    import('xterm-addon-web-links')
  ]);
  const terminal = new XtermTerminal({cols: 8, rows: 4, scrollback: 20});
  terminal.loadAddon(new WebLinksAddon(() => {}));
  const screen = document.createElement('div');
  const cell = document.createElement('span');
  screen.append(cell);
  document.body.append(screen);
  const core = terminalCore(terminal);
  core.screenElement = screen;
  core._mouseService = {getCoords: () => [2, 2]};
  terminalScreens.set(terminal, screen);
  disposableTerminals.push(terminal);
  await new Promise<void>((resolveWrite) => {
    terminal.write(`\x1B]8;;${destination}\x1B\\Build log ✓\x1B]8;;\x1B\\`, resolveWrite);
  });
  return terminal;
};

test('a named OSC 8 anchor wins over a URL-shaped automatic hit', () => {
  const osc = oscProvider((_row, callback) => callback([link(destination)]));
  const plain = webProvider((_row, callback) => callback([link('https://wrong.example/')]));
  const terminal = fixtureTerminal({providers: [osc, plain]});
  expect(resolve(terminal)).toEqual({
    kind: 'hit',
    target: {kind: 'anchor', url: destination, text: 'Build log ✓'}
  });
});

test('a plain hit uses the supplied terminal pointer row in scrollback', () => {
  let requestedRow = 0;
  const empty = oscProvider((_row, callback) => callback([]));
  const plain = webProvider((row, callback) => {
    requestedRow = row;
    callback([link(destination, {start: {x: 1, y: 42}, end: {x: 30, y: 42}})]);
  });
  const terminal = fixtureTerminal({providers: [empty, plain], viewportY: 41});
  expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'plain', url: destination}});
  expect(requestedRow).toBe(42);
});

test('the pinned xterm OSC provider returns per-row ranges and the adapter joins a wrapped label', async () => {
  const terminal = await createRealWrappedTerminal();
  const provider = terminalCore(terminal).linkifier2._linkProviders[0];
  const firstRow: ILink[] = [];
  const secondRow: ILink[] = [];
  provider.provideLinks(1, (links) => firstRow.push(...(links ?? [])));
  provider.provideLinks(2, (links) => secondRow.push(...(links ?? [])));
  expect(firstRow[0]?.range).toEqual({start: {x: 1, y: 1}, end: {x: 8, y: 1}});
  expect(secondRow[0]?.range).toEqual({start: {x: 1, y: 2}, end: {x: 3, y: 2}});
  expect(resolve(terminal)).toEqual({
    kind: 'hit',
    target: {kind: 'anchor', url: destination, text: 'Build log ✓'}
  });
});

test('a wrapped detected URL resolves from its continuation row', () => {
  const empty = oscProvider((_row, callback) => callback([]));
  const plain = webProvider((_row, callback) =>
    callback([link(destination, {start: {x: 1, y: 1}, end: {x: 12, y: 2}})])
  );
  const terminal = fixtureTerminal({providers: [empty, plain], pointerRow: 2});
  expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'plain', url: destination}});
});

test('provider layout mismatches are unavailable instead of silently misclassifying hits', () => {
  const osc = oscProvider((_row, callback) => callback([link(destination)]));
  const plain = webProvider((_row, callback) => callback([link('https://plain.example/')]));
  const unknown: Provider = {provideLinks: (_row, callback) => callback([link(destination)])};
  const extra = fixtureTerminal({providers: [osc, plain, plain]});
  const reversed = fixtureTerminal({providers: [plain, osc]});
  const replaced = fixtureTerminal({providers: [unknown, plain]});
  expect(resolve(extra)).toEqual({kind: 'unavailable', reason: 'unknown-provider-layout'});
  expect(resolve(reversed)).toEqual({kind: 'unavailable', reason: 'unknown-provider-layout'});
  expect(resolve(replaced)).toEqual({kind: 'unavailable', reason: 'unknown-provider-layout'});
});

test('an unsupported xterm version is unavailable even when the hit context is valid', () => {
  const osc = oscProvider((_row, callback) => callback([link(destination)]));
  const plain = webProvider((_row, callback) => callback([]));
  const terminal = fixtureTerminal({providers: [osc, plain]});
  // SAFETY: both imports share this mutable JSON object; restore its version before returning.
  const metadata = xtermMetadata as {version: string};
  const pinnedVersion = metadata.version;
  metadata.version = '5.4.0';
  try {
    expect(resolve(terminal)).toEqual({kind: 'unavailable', reason: 'unsupported-xterm-version'});
  } finally {
    metadata.version = pinnedVersion;
  }
  expect(resolve(terminal)).toEqual({
    kind: 'hit',
    target: {kind: 'anchor', url: destination, text: 'Build log ✓'}
  });
});

test('a missing hit is distinct from provider failures', () => {
  const empty = fixtureTerminal({
    providers: [oscProvider((_row, callback) => callback([])), webProvider((_row, callback) => callback([]))]
  });
  const unresolved = fixtureTerminal({
    providers: [oscProvider(() => {}), webProvider((_row, callback) => callback([link(destination)]))]
  });
  const throwing = fixtureTerminal({
    providers: [
      oscProvider(() => {
        throw new Error('synthetic provider failure');
      }),
      webProvider((_row, callback) => callback([]))
    ]
  });
  expect(resolve(empty)).toEqual({kind: 'none'});
  expect(resolve(unresolved)).toEqual({kind: 'unavailable', reason: 'provider-did-not-reply'});
  expect(resolve(throwing)).toEqual({kind: 'unavailable', reason: 'provider-threw'});
});

test('invalid pointer contexts report why the adapter is unavailable', () => {
  const osc = oscProvider((_row, callback) => callback([]));
  const plain = webProvider((_row, callback) => callback([]));
  const terminal = fixtureTerminal({providers: [osc, plain], coords: [81, 1]});
  const outside = fixtureTerminal({providers: [osc, plain]});
  expect(resolve(terminal)).toEqual({kind: 'unavailable', reason: 'invalid-pointer-coordinates'});
  expect(resolve(outside, false)).toEqual({kind: 'unavailable', reason: 'outside-terminal-screen'});
});

test('wrapped label recovery fails closed when its previous buffer line is missing', () => {
  const osc = oscProvider((_row, callback) => callback([link(destination, {start: {x: 1, y: 2}, end: {x: 3, y: 2}})]));
  const plain = webProvider((_row, callback) => callback([]));
  const terminal = fixtureTerminal({
    providers: [osc, plain],
    pointerRow: 2,
    lines: [undefined, 'g ✓'],
    wrappedRows: [2]
  });
  expect(resolve(terminal)).toEqual({kind: 'unavailable', reason: 'missing-buffer-line'});
});

test('renderer anchors use href rather than a URL-shaped visible label', () => {
  const anchor = document.createElement('a');
  anchor.href = destination;
  anchor.innerHTML = '<span>https://wrong.example/</span>';
  document.body.append(anchor);
  expect(anchorLinkTarget(anchor.firstChild)).toEqual({
    kind: 'anchor',
    url: destination,
    text: 'https://wrong.example/'
  });
  expect(validWebUrl('file:///private')).toBeNull();
  expect(validWebUrl('https://example.org/a%2Fb?q=One#L42')).toBe(destination);
});
