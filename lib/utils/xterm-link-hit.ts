/**
 * @file Resolves a pointer hit against xterm 5.3.0's installed link providers.
 *
 * xterm exposes activation callbacks but no public hit-test API. Keep the
 * private shape and version check here so an xterm upgrade fails closed until
 * the adapter is ported and tested.
 */
import type {IBufferRange, ILink, Terminal} from 'xterm';
import xtermMetadata from 'xterm/package.json';
import {linkTarget, visibleLinkText, type LinkTarget} from '@shared/types/links';

type Provider = {provideLinks: (row: number, callback: (links: ILink[] | undefined) => void) => void};
type XtermCore = {
  screenElement?: HTMLElement;
  _mouseService?: {
    getCoords: (event: MouseEvent, element: HTMLElement, cols: number, rows: number) => number[] | undefined;
  };
  linkifier2?: {_linkProviders?: Provider[]};
};
type XtermWithCore = Terminal & {_core?: XtermCore};
type LinkSource = {screen: HTMLElement; mouse: NonNullable<XtermCore['_mouseService']>; providers: Provider[]};
type Cell = {x: number; y: number};

const linkSource = (terminal: Terminal): LinkSource | null => {
  // SAFETY: xterm 5.3.0 owns this private core; required members are checked below.
  const core = (terminal as XtermWithCore)._core;
  if (!core) return null;
  const screen = core.screenElement;
  const mouse = core._mouseService;
  const providers = core.linkifier2?._linkProviders;
  if (!screen || !mouse) return null;
  if (!Array.isArray(providers)) return null;
  if (providers.length < 2) return null;
  return {screen, mouse, providers};
};

const isCellCoordinate = (value: number | undefined, maximum: number): value is number => {
  if (value === undefined) return false;
  if (!Number.isInteger(value)) return false;
  return value >= 1 && value <= maximum;
};

const mouseCoordinates = (terminal: Terminal, event: MouseEvent, source: LinkSource): number[] | undefined => {
  try {
    return source.mouse.getCoords(event, source.screen, terminal.cols, terminal.rows);
  } catch {
    return undefined;
  }
};

const pointerCell = (terminal: Terminal, event: MouseEvent, source: LinkSource): Cell | null => {
  const target = event.target;
  if (!(target instanceof globalThis.window.Node)) return null;
  if (!source.screen.contains(target)) return null;
  const coords = mouseCoordinates(terminal, event, source);
  const x = coords?.at(0);
  const viewportY = coords?.at(1);
  if (!isCellCoordinate(x, terminal.cols)) return null;
  if (!isCellCoordinate(viewportY, terminal.rows)) return null;
  return {x, y: viewportY + terminal.buffer.active.viewportY};
};

const providerLinks = (provider: Provider, row: number): ILink[] | null => {
  const replies: Array<ILink[] | undefined> = [];
  try {
    provider.provideLinks(row, (result) => {
      replies.push(result);
    });
  } catch {
    return null;
  }
  // Pinned providers answer synchronously. An asynchronous provider must not
  // let a lower-priority URL displace an unresolved OSC 8 destination.
  if (replies.length === 0) return null;
  return replies.at(0) ?? [];
};

const linkAt = (range: IBufferRange, x: number, y: number, cols: number): boolean => {
  const start = range.start.y * cols + range.start.x;
  const end = range.end.y * cols + range.end.x;
  const position = y * cols + x;
  return start <= position && position <= end;
};

const anchorLabel = (terminal: Terminal, range: IBufferRange): string => {
  const parts: string[] = [];
  for (let row = range.start.y; row <= range.end.y; row += 1) {
    const line = terminal.buffer.active.getLine(row - 1);
    if (!line) return '';
    const start = row === range.start.y ? range.start.x - 1 : 0;
    const end = row === range.end.y ? range.end.x : terminal.cols;
    parts.push(line.translateToString(true, start, end));
  }
  return visibleLinkText(parts.join(''));
};

const targetFromProvider = (terminal: Terminal, hit: ILink, index: number): LinkTarget | null =>
  index === 0
    ? linkTarget({kind: 'anchor', url: hit.text, text: anchorLabel(terminal, hit.range)})
    : linkTarget({kind: 'plain', url: hit.text});

const firstLinkHit = (source: LinkSource, cell: Cell, cols: number): {hit: ILink; index: number} | null => {
  for (const [index, provider] of source.providers.entries()) {
    const links = providerLinks(provider, cell.y);
    if (!links) return null;
    const hit = links.find((candidate) => linkAt(candidate.range, cell.x, cell.y, cols));
    if (hit) return {hit, index};
  }
  return null;
};

/**
 * Resolves the actual destination under a terminal pointer, preferring OSC 8.
 *
 * @example A link provider returning `Build log ✓` for an OSC 8 range yields
 * `{kind: 'anchor', url: destination, text: 'Build log ✓'}`.
 */
export const resolveTerminalLink = (terminal: Terminal, event: MouseEvent): LinkTarget | null => {
  if (xtermMetadata.version !== '5.3.0') return null;
  const source = linkSource(terminal);
  if (!source) return null;
  const cell = pointerCell(terminal, event, source);
  if (!cell) return null;
  const found = firstLinkHit(source, cell, terminal.cols);
  return found ? targetFromProvider(terminal, found.hit, found.index) : null;
};
