/** @file Detect complete web destinations without decoding or changing their spelling. */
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

function trimSurroundingPunctuation(candidate: string, preceding: string | undefined): string {
  // Count once so a long run of trailing brackets takes linear time.
  const surplus = closingSurplus(candidate);
  // Bare punctuation is legal in paths and queries. Only discard it when
  // it follows an actual closing delimiter, as in "(https://example.org).".
  let end = candidate.length;
  let confirmedEnd = end;
  let quote = preceding;
  while (end > 0) {
    const last = candidate.charAt(end - 1);
    end--;
    if (/[.,!?;:]/u.test(last)) continue;
    const count = surplus.get(last) ?? 0;
    if (count > 0) surplus.set(last, count - 1);
    else if (last === quote && /['`]/u.test(last)) quote = undefined;
    else break;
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
    const candidate = trimSurroundingPunctuation(match[0], text[match.index - 1]);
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
