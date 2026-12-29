/** @file Verifies pinned xterm hit resolution and renderer anchor extraction. */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import type {IBufferRange, ILink, Terminal} from 'xterm';
import xtermMetadata from 'xterm/package.json';
import {validWebUrl} from '@shared/types/links';
import {detectedWebLinks, TerminalWebLinks} from '../../lib/utils/terminal-web-links';
import {anchorLinkTarget} from '../../lib/utils/dom-link';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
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
  Object.assign({provideLinks}, {kind: 'velocetty-web'});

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
                getCell: () => ({getChars: () => 'x'}),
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

const createRealWrappedTerminal = async (
  text = `\x1B]8;;${destination}\x1B\\Build log ✓\x1B]8;;\x1B\\`,
  cols = 8
): Promise<Terminal> => {
  const {Terminal: XtermTerminal} = await import('xterm');
  const terminal = new XtermTerminal({cols, rows: 8, scrollback: 20});
  terminal.loadAddon(new TerminalWebLinks(() => {}));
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
    terminal.write(text, resolveWrite);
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

const labelled = (url: string, text: string) => `\x1B]8;;${url}\x07${text}\x1B]8;;\x07`;

test('an unsupported OSC destination never falls back to a URL-shaped label', async () => {
  const terminal = await createRealWrappedTerminal(labelled('file:///ignored', 'https://example.org/'));
  expect(resolve(terminal)).toEqual({kind: 'none'});
});

test('the installed provider preserves parentheses and escapes in a wrapped destination', async () => {
  const url = 'https://example.org/a(b)c%20d?q=2#id';
  const terminal = await createRealWrappedTerminal(url);
  expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'plain', url}});
});

test('an early wide-cell wrap preserves the whole label without a padding space', async () => {
  const text = '1234567界X';
  const terminal = await createRealWrappedTerminal(labelled(destination, text));
  expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'anchor', url: destination, text}});
});

test('separate OSC instances of the same URL keep separate labels across a wrap', async () => {
  const terminal = await createRealWrappedTerminal(labelled(destination, '12345678') + labelled(destination, 'next'));
  expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'anchor', url: destination, text: 'next'}});
});

test('a generated wrapped anchor resolves from every row without changing the buffer', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({min: 5, max: 25}), fc.stringMatching(/^[a-zA-Z0-9]{1,15}$/), async (cols, suffix) => {
      const text = 'a'.repeat(cols) + suffix;
      const terminal = await createRealWrappedTerminal(labelled(destination, text) + '!', cols);
      const core = terminalCore(terminal);
      const buffer = terminal.buffer.active;
      const original = Array.from({length: buffer.length}, (_, i) => buffer.getLine(i)?.translateToString());
      for (let row = 1; row <= Math.ceil(text.length / cols); row++) {
        core._mouseService = {getCoords: () => [1, row]};
        expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'anchor', url: destination, text}});
      }
      expect(Array.from({length: buffer.length}, (_, i) => buffer.getLine(i)?.translateToString())).toEqual(original);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('plain destinations retain literal apostrophes in paths and queries', async () => {
  const url = "https://example.org/a'b?q=c'd";
  expect(resolve(await createRealWrappedTerminal(url))).toEqual({kind: 'hit', target: {kind: 'plain', url}});
});

test('plain destinations exclude surrounding sentence and shell delimiters', async () => {
  const cases = [
    ["['https://example.org/a'b'].", "https://example.org/a'b"],
    ["https://example.org/ends'", "https://example.org/ends'"],
    ['See (https://example.org/docs).', 'https://example.org/docs'],
    ["curl 'https://example.org/a(b)'", 'https://example.org/a(b)'],
    ["curl 'https://example.org/a'b?q=c'd'", "https://example.org/a'b?q=c'd"],
    ['https://example.org/a(b)).', 'https://example.org/a(b)']
  ] as const;

  for (const [row, expected] of cases) {
    const terminal = await createRealWrappedTerminal(row, 13);
    const buffer = terminal.buffer.active;
    const links = detectedWebLinks(terminal, buffer.baseY + buffer.cursorY + 1, () => {});
    expect(links.map((detected) => detected.text)).toEqual([expected]);
    const range = links.at(0)?.range;
    expect(range && rangeCharacters(buffer, range, terminal.cols)).toBe(expected);
  }
});

test('both cells of a final wide glyph belong to the plain link', async () => {
  const prefix = 'https://example.org/';
  const url = prefix + '界';
  const terminal = await createRealWrappedTerminal(url, 40);
  const core = terminalCore(terminal);
  for (const x of [prefix.length + 1, prefix.length + 2]) {
    core._mouseService = {getCoords: () => [x, 1]};
    expect(resolve(terminal)).toEqual({kind: 'hit', target: {kind: 'plain', url}});
  }
  core._mouseService = {getCoords: () => [prefix.length + 3, 1]};
  expect(resolve(terminal)).toEqual({kind: 'none'});
});

function rangeCharacters(buffer: Terminal['buffer']['active'], {start, end}: IBufferRange, cols: number) {
  let actual = '';
  for (let row = start.y; row <= end.y; row++) {
    const line = buffer.getLine(row - 1);
    for (let column = row === start.y ? start.x : 1; column <= (row === end.y ? end.x : cols); column++) {
      actual += line?.getCell(column - 1)?.getChars() ?? '';
    }
  }
  return actual;
}

test('detected ranges reproduce only the plain URL across generated wraps', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({min: 6, max: 35}),
      fc.nat(30),
      fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/),
      async (cols, offset, part) => {
        const plain = `https://example.org/${part}界`;
        const prefix = `${labelled(destination, 'https://hidden.org/')} ${'x'.repeat(offset)} `;
        const terminal = await createRealWrappedTerminal(`${prefix}(${plain}).`, cols);
        const buffer = terminal.buffer.active;
        const links = detectedWebLinks(terminal, buffer.baseY + buffer.cursorY + 1, () => {});
        expect(links.map((link) => link.text)).toEqual([plain]);
        for (const {
          range: {start, end},
          text
        } of links) {
          const actual = rangeCharacters(buffer, {start, end}, cols);
          expect(actual).toBe(text);
          expect(
            buffer
              .getLine(end.y - 1)
              ?.getCell(end.x - 1)
              ?.getWidth()
          ).toBe(0);
        }
      }
    ),
    {numRuns: fastCheckRunCount()}
  );
});
