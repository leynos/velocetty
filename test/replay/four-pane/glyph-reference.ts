/** @file Render independent Canvas references for selected terminal cells. */
import type {Terminal} from '@xterm/xterm';
import type {SelectedGlyphProbe} from './selected-glyph';

export type GlyphCaptureRequest = Readonly<{
  probe: SelectedGlyphProbe;
  screenHeight: number;
  width: number;
  height: number;
}>;

export type GlyphReferenceCell = Readonly<{
  pane: number;
  row: number;
  column: number;
  glyph: string;
  width: number;
  height: number;
  expected: string;
  alternatives: string[];
}>;

export type GlyphReferenceResult =
  | Readonly<{pane: number; valid: true; cells: readonly GlyphReferenceCell[]}>
  | Readonly<{pane: number; valid: false; reason: string}>;

type ReferenceCellInput = Readonly<{
  probe: SelectedGlyphProbe;
  term: Terminal;
  glyph: string;
  column: number;
  width: number;
  height: number;
  fontSize: number;
}>;

type GlyphBufferCell = Readonly<{
  getWidth(): number;
  getChars(): string;
  isInvisible(): number;
  isBold(): number;
  isItalic(): number;
}>;

type GlyphBufferLine = Readonly<{
  getCell(column: number): GlyphBufferCell | undefined;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}>;

type FontScaleInput = Readonly<{term: Terminal; height: number; screenHeight: number}>;
type CellRasterInput = Readonly<{probe: SelectedGlyphProbe; column: number; width: number; height: number}>;

/** Called in the page realm; helpers are nested so Playwright serializes them together. */
export async function renderExpectedGlyphCells(
  requests: readonly GlyphCaptureRequest[]
): Promise<GlyphReferenceResult[]> {
  await document.fonts.ready;
  // Playwright serializes only this callback, so its helpers must remain nested.
  // oxlint-disable unicorn/consistent-function-scoping -- The browser callback is the serialization boundary.
  function visibleHost(pane: number) {
    const hosts = [...document.querySelectorAll('.term_wrapper')].filter((element) => {
      const screen = element.querySelector('.xterm-screen');
      return screen !== null && screen.getBoundingClientRect().x >= 0;
    });
    return hosts.at(pane);
  }

  function isVisibleMarkerGlyph(cell: GlyphBufferCell | undefined, glyph: string) {
    if (!cell) return false;
    if (cell.getWidth() !== 1) return false;
    if (cell.getChars() !== glyph) return false;
    return !cell.isInvisible();
  }

  function cellRasterSize({probe, column, width, height}: CellRasterInput) {
    const left = Math.floor((column * width) / probe.columns);
    const right = Math.floor(((column + 1) * width) / probe.columns);
    const top = Math.floor((probe.row * height) / probe.rows);
    const bottom = Math.floor(((probe.row + 1) * height) / probe.rows);
    const cellWidth = right - left;
    const cellHeight = bottom - top;
    if (cellWidth < 1) return null;
    if (cellHeight < 1) return null;
    return {width: cellWidth, height: cellHeight};
  }

  function canvasPixels({
    bufferCell,
    glyph,
    fontSize,
    term,
    width,
    height
  }: Readonly<{
    bufferCell: GlyphBufferCell;
    glyph: string;
    fontSize: number;
    term: Terminal;
    width: number;
    height: number;
  }>) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    const weight = bufferCell.isBold()
      ? (term.options.fontWeightBold ?? 'bold')
      : (term.options.fontWeight ?? 'normal');
    const style = bufferCell.isItalic() ? 'italic ' : '';
    context.font = `${style}${weight} ${fontSize}px ${term.options.fontFamily}`;
    context.textAlign = 'center';
    // Chromium xterm atlases use the ideographic baseline at the foot of the cell.
    context.textBaseline = 'ideographic';
    context.fillStyle = '#fff';
    context.fillText(glyph, width / 2, height);
    const bytes = context.getImageData(0, 0, width, height).data;
    let binary = '';
    for (let start = 0; start < bytes.length; start += 8192) {
      binary += String.fromCodePoint(...bytes.subarray(start, start + 8192));
    }
    return btoa(binary);
  }

  function competingGlyphs(glyph: string) {
    const group = ['0123456789O', 'PR', 'EF'].find((value) => value.includes(glyph));
    return [...(group ?? '')].filter((other) => other !== glyph);
  }

  function referenceCell({
    probe,
    term,
    glyph,
    column,
    width,
    height,
    fontSize
  }: ReferenceCellInput): GlyphReferenceCell | null {
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + probe.row);
    const bufferCell = line?.getCell(column);
    if (bufferCell === undefined) return null;
    if (!isVisibleMarkerGlyph(bufferCell, glyph)) return null;
    const size = cellRasterSize({probe, column, width, height});
    if (!size) return null;
    const expected = canvasPixels({bufferCell, glyph, fontSize, term, ...size});
    if (!expected) return null;
    const alternatives: string[] = [];
    for (const other of competingGlyphs(glyph)) {
      const alternate = canvasPixels({bufferCell, glyph: other, fontSize, term, ...size});
      if (!alternate) return null;
      alternatives.push(alternate);
    }
    return {
      pane: probe.pane,
      row: probe.row,
      column,
      glyph,
      width: size.width,
      height: size.height,
      alternatives,
      expected
    };
  }

  function isCurrentMarker(line: GlyphBufferLine | undefined, probe: SelectedGlyphProbe) {
    if (!line) return false;
    return line.translateToString(true, probe.column, probe.column + probe.marker.length) === probe.marker;
  }

  function scaledFontSize({term, height, screenHeight}: FontScaleInput) {
    if (screenHeight <= 0) return null;
    const size = (term.options.fontSize ?? 0) * (height / screenHeight);
    if (!Number.isFinite(size)) return null;
    if (size <= 0) return null;
    if (!term.options.fontFamily) return null;
    return size;
  }

  function drawProbe({probe, width, height, screenHeight}: GlyphCaptureRequest): GlyphReferenceResult {
    const host = visibleHost(probe.pane);
    if (!host)
      return {pane: probe.pane, valid: false, reason: 'Pane host missing while rendering the Canvas reference'};
    const {term} = globalThis.fourPaneMount(host);
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + probe.row);
    if (!isCurrentMarker(line, probe)) {
      return {pane: probe.pane, valid: false, reason: 'Buffer marker changed before raster comparison'};
    }
    const fontSize = scaledFontSize({term, height, screenHeight});
    if (fontSize === null) {
      return {pane: probe.pane, valid: false, reason: 'Terminal font details are unavailable'};
    }
    const cells: GlyphReferenceCell[] = [];
    for (const [offset, glyph] of [...probe.marker].entries()) {
      const column = probe.column + offset;
      const captured = referenceCell({probe, term, glyph, column, width, height, fontSize});
      if (!captured) return {pane: probe.pane, valid: false, reason: `Cannot render marker cell ${column}`};
      cells.push(captured);
    }
    return {pane: probe.pane, valid: true, cells};
  }

  return requests.map((request) => drawProbe(request));
}
