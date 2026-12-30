/**
 * @file Read parser, delivery and font state from the mounted terminal probe.
 * Replay checks use these non-mutating queries through `withProbe`; `probe.ts`
 * exposes them with the probe lifecycle and deliberate fault commands.
 */
import type {Page} from 'playwright';
import {withProbe} from './probe-handle';

/** Example: snapshot(page) captures parser state independently of screenshots. */
export function snapshot(page: Page) {
  return withProbe(page, ({term, writes, frames}) => {
    const buffer = term.buffer.active;
    const lines = Array.from({length: buffer.length}, (_, y) => {
      const line = buffer.getLine(y);
      if (!line) throw new Error('Missing xterm line');
      const cells = Array.from({length: term.cols}, (_, x) => {
        const cell = line.getCell(x);
        if (!cell) throw new Error('Missing xterm cell');
        return [
          cell.getChars(),
          cell.getWidth(),
          cell.getFgColor(),
          cell.getBgColor(),
          cell.isBold(),
          cell.isItalic(),
          cell.isUnderline(),
          cell.isInverse(),
          cell.getFgColorMode(),
          cell.getBgColorMode(),
          cell.isDim(),
          cell.isBlink(),
          cell.isInvisible(),
          cell.isStrikethrough(),
          cell.isOverline()
        ];
      });
      return {wrapped: line.isWrapped, text: line.translateToString(true), cells};
    });
    return {
      lines,
      columns: term.cols,
      rows: term.rows,
      buffer: buffer.type,
      cursor: [buffer.cursorX, buffer.cursorY],
      scrollback: buffer.baseY,
      writes,
      frames,
      font: term.options.fontFamily,
      scale: devicePixelRatio
    };
  });
}

/** Example: parsedThrough(page, 21) checks acknowledged UTF-8 bytes. */
export async function parsedThrough(page: Page, offset: number) {
  const count = await withProbe(page, ({writes}) => {
    return writes
      .filter((sample) => sample.lag >= 0)
      .reduce(
        (total, sample) => total + (sample.bytesHex?.length ?? new TextEncoder().encode(sample.data).length * 2) / 2,
        0
      );
  });
  return count >= offset;
}

/** Return parsed bytes. Example: deliveredBytes(page) returns 'c3a9' for UTF-8 é. */
export function deliveredBytes(page: Page) {
  return withProbe(page, ({writes}) =>
    writes
      .filter((sample) => sample.lag >= 0)
      .map(
        (sample) =>
          sample.bytesHex ??
          Array.from(new TextEncoder().encode(sample.data), (byte) => byte.toString(16).padStart(2, '0')).join('')
      )
      .join('')
  );
}

/** Example: countWrites(page) observes delivery during a screenshot. */
export function countWrites(page: Page) {
  return withProbe(page, ({writes}) => writes.length);
}

/** Example: readFontOptions(page) returns the mounted terminal's CSS font settings. */
export function readFontOptions(page: Page) {
  return withProbe(page, ({term}) => {
    const {fontFamily, fontSize} = term.options;
    return {fontFamily, fontSize};
  });
}
