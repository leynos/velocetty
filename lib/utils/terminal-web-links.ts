/** @file Detect complete web destinations without decoding or changing their spelling.
 * Register the xterm ILinkProvider through lib/components/term.tsx. Use
 * terminal-link-cells.ts for wrapped cell geometry and OSC identity.
 */
import type {IDisposable, ILink, ILinkProvider, ITerminalAddon, Terminal} from 'xterm';
import {oscIdentity, wrappedWidth} from './terminal-link-cells';
import {validWebUrl} from '@shared/types/links';

type Position = {x: number; y: number};
type RowText = {text: string; cells: {start: Position; end: Position}[]};

function appendRow(terminal: Terminal, y: number, output: RowText) {
  const line = terminal.buffer.active.getLine(y - 1);
  if (!line) return;
  const width = wrappedWidth(terminal, y);
  for (let x = 1; x <= width; x++) {
    const cell = line.getCell(x - 1);
    if (!cell || cell.getWidth() === 0) continue;
    // An OSC label is never a source of automatic destinations.
    const text = oscIdentity(cell) ? ' ' : cell.getChars() || ' ';
    output.text += text;
    const span = {start: {x, y}, end: {x: x + cell.getWidth() - 1, y}};
    for (let i = 0; i < text.length; i++) output.cells.push(span);
  }
}

function logicalRow(terminal: Terminal, row: number): RowText {
  const buffer = terminal.buffer.active;
  let first = row;
  while (first > 1 && buffer.getLine(first - 1)?.isWrapped) first--;
  const output: RowText = {text: '', cells: []};
  for (let y = first; y <= row || buffer.getLine(y - 1)?.isWrapped; y++) {
    appendRow(terminal, y, output);
  }
  return output;
}

type Activate = (event: MouseEvent, url: string) => void;

const delimiters = new Map([
  [')', '('],
  [']', '['],
  ['}', '{']
]);

function closingSurplus(candidate: string) {
  const counts = new Map<string, number>();
  for (const [closing, opening] of delimiters) {
    counts.set(closing, candidate.split(closing).length - candidate.split(opening).length);
  }
  return counts;
}

function surroundingOpeners({input: text, index}: RegExpExecArray) {
  let start = index;
  while (start > 0 && /[({['`]/u.test(text.charAt(start - 1))) start--;
  return text.slice(start, index);
}

function matchingOpener(last: string) {
  if (last === "'" || last === '`') return last;
  return delimiters.get(last);
}

function trimSurroundingPunctuation(match: RegExpExecArray): string {
  const candidate = match[0];
  const preceding = surroundingOpeners(match);
  // Without a matching opener, even a trailing ')' can be literal query data.
  if (!preceding) return candidate;
  const surplus = closingSurplus(candidate);
  let confirmedEnd = candidate.length;
  let opener = 0;
  for (let end = candidate.length - 1; end >= 0; end--) {
    const last = candidate.charAt(end);
    if (/[.,!?;:]/u.test(last)) continue;
    const opening = matchingOpener(last);
    if (!opening) break;
    opener = preceding.indexOf(opening, opener);
    if (opener < 0) break;
    // Symmetric quotes are bounded by the available preceding openers.
    const count = surplus.get(last) ?? preceding.length;
    if (count <= 0) break;
    surplus.set(last, count - 1);
    opener++;
    confirmedEnd = end;
  }
  return candidate.slice(0, confirmedEnd);
}

function linkRange(cells: RowText['cells'], index: number, length: number) {
  const start = cells.at(index)?.start;
  const end = cells.at(index + length - 1)?.end;
  return start && end ? {start, end} : undefined;
}

/** Example: a wrapped https://example.org/a(b)%20c retains the parentheses and escape. */
export function detectedWebLinks(terminal: Terminal, row: number, activate: Activate): ILink[] {
  const {text, cells} = logicalRow(terminal, row);
  const links: ILink[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/giu)) {
    const candidate = trimSurroundingPunctuation(match);
    const url = validWebUrl(candidate);
    if (!url) continue;
    const range = linkRange(cells, match.index, url.length);
    if (range) links.push({text: url, range, activate});
  }
  return links;
}

/** Example: load once per mounted Term and dispose the registration on unmount. */
export class TerminalWebLinks implements ITerminalAddon {
  private registration?: IDisposable;
  constructor(readonly open: Activate) {}

  activate(terminal: Terminal) {
    const provider: ILinkProvider & {kind: 'velocetty-web'} = {
      kind: 'velocetty-web',
      provideLinks: (row, callback) => callback(detectedWebLinks(terminal, row, this.open))
    };
    this.registration = terminal.registerLinkProvider(provider);
  }

  dispose() {
    this.registration?.dispose();
  }
}
