/**
 * @file Resolves a pointer hit against xterm 5.3.0's installed link providers.
 *
 * xterm exposes activation callbacks but no public hit-test API. Keep its
 * private provider and mouse-service layout behind this versioned adapter.
 */
import type {IBufferRange, ILink, Terminal} from 'xterm';
import {rangesText, anchorId, touchesWrappedEdge, wrappedWidth} from './terminal-link-cells';
import xtermMetadata from 'xterm/package.json';
import {linkTarget, visibleLinkText, type LinkTarget} from '@shared/types/links';

type Provider = {
  provideLinks: (row: number, callback: (links: ILink[] | undefined) => void) => void;
};
type ProviderCandidate = {
  provideLinks?: unknown;
  _bufferService?: unknown;
  _optionsService?: unknown;
  _oscLinkService?: unknown;
  kind?: unknown;
};
type LinkProviders = Readonly<{
  namedAnchor: Provider;
  detectedUrl: Provider;
}>;
type XtermCore = {
  screenElement?: HTMLElement;
  _mouseService?: {
    getCoords: (event: MouseEvent, element: HTMLElement, cols: number, rows: number) => number[] | undefined;
  };
  linkifier2?: {_linkProviders?: unknown};
};
type XtermWithCore = Terminal & {_core?: XtermCore};
type LinkSource = {screen: HTMLElement; mouse: NonNullable<XtermCore['_mouseService']>; providers: LinkProviders};
type Cell = {x: number; y: number};

export type TerminalLinkUnavailableReason =
  | 'unsupported-xterm-version'
  | 'missing-xterm-core'
  | 'missing-screen-element'
  | 'missing-mouse-service'
  | 'unknown-provider-layout'
  | 'invalid-event-target'
  | 'outside-terminal-screen'
  | 'mouse-service-failed'
  | 'invalid-pointer-coordinates'
  | 'provider-threw'
  | 'provider-did-not-reply'
  | 'missing-buffer-line';

export type TerminalLinkResolution =
  | {kind: 'hit'; target: LinkTarget}
  | {kind: 'none'}
  | {kind: 'unavailable'; reason: TerminalLinkUnavailableReason};

type Unavailable = Extract<TerminalLinkResolution, {kind: 'unavailable'}>;
type LinkSourceResult = {kind: 'source'; source: LinkSource} | Unavailable;
type PointerCellResult = {kind: 'cell'; cell: Cell} | Unavailable;
type LinkHit = {kind: 'named-anchor' | 'detected-url'; link: ILink; provider: Provider};
type SearchResult = {kind: 'hit'; hit: LinkHit} | {kind: 'none'} | Unavailable;
type ProviderLinksResult = {kind: 'links'; links: ILink[]} | Unavailable;
type AnchorLabelResult = {kind: 'label'; text: string} | Unavailable;

const unavailable = (reason: TerminalLinkUnavailableReason): Unavailable => ({kind: 'unavailable', reason});

const isProviderCandidate = (value: unknown): value is ProviderCandidate => typeof value === 'object' && value !== null;

const hasProviderFields = (candidate: unknown, requiredFields: readonly string[]): candidate is Provider => {
  if (!isProviderCandidate(candidate) || typeof candidate.provideLinks !== 'function') return false;
  return requiredFields.every((field) => Object.hasOwn(candidate, field));
};

const linkProviders = (candidate: unknown): LinkProviders | null => {
  if (!Array.isArray(candidate) || candidate.length !== 2) return null;
  const [osc, web] = candidate;
  // These fields and order are the pinned 5.3.0 OscLinkProvider and the
  // application provider registered by TerminalWebLinks.
  if (!hasProviderFields(osc, ['_bufferService', '_optionsService', '_oscLinkService'])) return null;
  if (!hasProviderFields(web, ['kind'])) return null;
  if (!('kind' in web) || web.kind !== 'velocetty-web') return null;
  return {namedAnchor: osc, detectedUrl: web};
};

const linkSource = (terminal: Terminal): LinkSourceResult => {
  // SAFETY: xterm 5.3.0 owns this private core; required members are checked below.
  const core = (terminal as XtermWithCore)._core;
  if (!core) return unavailable('missing-xterm-core');
  const screen = core.screenElement;
  if (!screen) return unavailable('missing-screen-element');
  const mouse = core._mouseService;
  if (!mouse) return unavailable('missing-mouse-service');
  const providers = linkProviders(core.linkifier2?._linkProviders);
  if (!providers) return unavailable('unknown-provider-layout');
  return {kind: 'source', source: {screen, mouse, providers}};
};

const isCellCoordinate = (value: number | undefined, maximum: number): value is number =>
  value !== undefined && Number.isInteger(value) && value >= 1 && value <= maximum;

const pointerCell = (terminal: Terminal, event: MouseEvent, source: LinkSource): PointerCellResult => {
  const target = event.target;
  if (!(target instanceof globalThis.window.Node)) return unavailable('invalid-event-target');
  if (!source.screen.contains(target)) return unavailable('outside-terminal-screen');

  let coords: number[] | undefined;
  try {
    coords = source.mouse.getCoords(event, source.screen, terminal.cols, terminal.rows);
  } catch {
    return unavailable('mouse-service-failed');
  }

  const x = coords?.at(0);
  const viewportY = coords?.at(1);
  if (!isCellCoordinate(x, terminal.cols) || !isCellCoordinate(viewportY, terminal.rows)) {
    return unavailable('invalid-pointer-coordinates');
  }
  return {kind: 'cell', cell: {x, y: viewportY + terminal.buffer.active.viewportY}};
};

const providerLinks = (provider: Provider, row: number): ProviderLinksResult => {
  const replies: Array<ILink[] | undefined> = [];
  try {
    provider.provideLinks(row, (result) => {
      replies.push(result);
    });
  } catch {
    return unavailable('provider-threw');
  }
  // The two pinned providers answer synchronously. An unresolved provider must
  // not let automatic URL detection displace an OSC 8 destination.
  if (replies.length !== 1) return unavailable('provider-did-not-reply');
  return {kind: 'links', links: replies[0] ?? []};
};

/** Example: a wrapped link includes both endpoints and all intervening cells. */
export const linkAt = (range: IBufferRange, x: number, y: number, cols: number): boolean => {
  const start = range.start.y * cols + range.start.x;
  const end = range.end.y * cols + range.end.x;
  const position = y * cols + x;
  return start <= position && position <= end;
};

const linkOnPointerRow = (provider: Provider, kind: LinkHit['kind'], cell: Cell, cols: number): SearchResult => {
  const response = providerLinks(provider, cell.y);
  if (response.kind === 'unavailable') return response;
  const link = response.links.find((candidate) => linkAt(candidate.range, cell.x, cell.y, cols));
  return link ? {kind: 'hit', hit: {kind, link, provider}} : {kind: 'none'};
};

const preferNamedAnchor = (hits: readonly LinkHit[]): LinkHit | null =>
  hits.find((hit) => hit.kind === 'named-anchor') ?? hits.find((hit) => hit.kind === 'detected-url') ?? null;

const isLinkOnRow = (candidate: ILink, row: number, url: string): boolean => {
  if (candidate.text !== url) return false;
  if (candidate.range.start.y !== row) return false;
  return candidate.range.end.y === row;
};

type WrappedRow = Readonly<{row: number; cols: number; edge: 'start' | 'end'}>;

const wrappedRowLink = (provider: Provider, url: string, {row, cols, edge}: WrappedRow): SearchResult => {
  const response = providerLinks(provider, row);
  if (response.kind === 'unavailable') return response;
  const link = response.links.find(
    (candidate) => isLinkOnRow(candidate, row, url) && touchesWrappedEdge(candidate.range, cols, edge)
  );
  return link ? {kind: 'hit', hit: {kind: 'named-anchor', link, provider}} : {kind: 'none'};
};

const previousWrappedLink = (
  terminal: Terminal,
  provider: Provider,
  range: IBufferRange,
  url: string
): SearchResult => {
  const {start} = range;
  if (start.y <= 1 || start.x !== 1) return {kind: 'none'};
  const line = terminal.buffer.active.getLine(start.y - 1);
  if (!line) return unavailable('missing-buffer-line');
  if (!line.isWrapped) return {kind: 'none'};
  if (!terminal.buffer.active.getLine(start.y - 2)) return unavailable('missing-buffer-line');
  return wrappedRowLink(provider, url, {row: start.y - 1, cols: wrappedWidth(terminal, start.y - 1), edge: 'end'});
};

const nextWrappedLink = (terminal: Terminal, provider: Provider, range: IBufferRange, url: string): SearchResult => {
  const {end} = range;
  if (end.x < wrappedWidth(terminal, end.y) || end.y >= terminal.buffer.active.length) return {kind: 'none'};
  const line = terminal.buffer.active.getLine(end.y);
  if (!line) return unavailable('missing-buffer-line');
  if (!line.isWrapped) return {kind: 'none'};
  return wrappedRowLink(provider, url, {row: end.y + 1, cols: terminal.cols, edge: 'start'});
};

type RangesResult = {kind: 'ranges'; ranges: IBufferRange[]} | Unavailable;

const adjacentRanges = (terminal: Terminal, hit: LinkHit, adjacent: typeof previousWrappedLink): RangesResult => {
  const ranges: IBufferRange[] = [];
  const id = anchorId(terminal, hit.link.range);
  let range = hit.link.range;
  for (;;) {
    const next = adjacent(terminal, hit.provider, range, hit.link.text);
    if (next.kind === 'unavailable') return next;
    if (next.kind === 'none') break;
    range = next.hit.link.range;
    if (!id || anchorId(terminal, range) !== id) break;
    ranges.push(range);
  }
  return {kind: 'ranges', ranges};
};

const anchorLabel = (terminal: Terminal, hit: LinkHit): AnchorLabelResult => {
  const previous = adjacentRanges(terminal, hit, previousWrappedLink);
  if (previous.kind === 'unavailable') return previous;
  const next = adjacentRanges(terminal, hit, nextWrappedLink);
  if (next.kind === 'unavailable') return next;
  const parts = rangesText(terminal, [...previous.ranges.toReversed(), hit.link.range, ...next.ranges]);
  return parts === null ? unavailable('missing-buffer-line') : {kind: 'label', text: visibleLinkText(parts)};
};

const targetForHit = (terminal: Terminal, hit: LinkHit): TerminalLinkResolution => {
  if (hit.kind === 'detected-url') {
    const target = linkTarget({kind: 'plain', url: hit.link.text});
    return target ? {kind: 'hit', target} : {kind: 'none'};
  }
  const label = anchorLabel(terminal, hit);
  if (label.kind === 'unavailable') return label;
  const target = linkTarget({kind: 'anchor', url: hit.link.text, text: label.text});
  return target ? {kind: 'hit', target} : {kind: 'none'};
};

/**
 * Resolves the actual destination under a terminal pointer, preferring a named
 * OSC 8 anchor to an automatic URL hit.
 *
 * @example A valid OSC 8 hit returns `{kind: 'hit', target: {kind: 'anchor', ...}}`.
 */
export const resolveTerminalLink = (terminal: Terminal, event: MouseEvent): TerminalLinkResolution => {
  if (xtermMetadata.version !== '5.3.0') return unavailable('unsupported-xterm-version');
  const sourceResult = linkSource(terminal);
  if (sourceResult.kind === 'unavailable') return sourceResult;
  const source = sourceResult.source;
  const cellResult = pointerCell(terminal, event, source);
  if (cellResult.kind === 'unavailable') return cellResult;
  const cell = cellResult.cell;

  const namedAnchor = linkOnPointerRow(source.providers.namedAnchor, 'named-anchor', cell, terminal.cols);
  if (namedAnchor.kind === 'unavailable') return namedAnchor;
  const detectedUrl = linkOnPointerRow(source.providers.detectedUrl, 'detected-url', cell, terminal.cols);
  if (detectedUrl.kind === 'unavailable') return detectedUrl;
  const hits = [namedAnchor, detectedUrl].flatMap((result) => (result.kind === 'hit' ? [result.hit] : []));
  const preferred = preferNamedAnchor(hits);
  return preferred ? targetForHit(terminal, preferred) : {kind: 'none'};
};
