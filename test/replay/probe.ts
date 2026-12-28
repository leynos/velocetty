/** @file Measure input delivered to xterm and capture cells after parser callbacks. */
import type {Terminal} from 'xterm';
import type {Page} from 'playwright';
import {observeTerminal} from '../e2e/terminal-restore-probe';
import manifest from './fixtures/synthetic-v1/manifest.json';

type WriteSample = {data: string; lag: number};
declare global {
  var __baudProbe: {term: Terminal; writes: WriteSample[]; frames: number[]};
}

/** Example: installProbe(page) observes the original terminal across tab changes. */
export async function installProbe(page: Page, size: {columns: number; rows: number} | null = manifest.geometry) {
  await observeTerminal(page);
  await page.evaluate((geometry) => {
    const terminal: unknown = globalThis.__velocettyRestoreCapture?.terminal;
    if (!terminal) throw new Error('No active terminal');
    // SAFETY: The existing restore fixture returns a mounted xterm instance.
    const term = terminal as Terminal;
    const state: typeof globalThis.__baudProbe = {term, writes: [], frames: []};
    globalThis.__baudProbe = state;
    if (geometry) term.resize(geometry.columns, geometry.rows);
    term.reset();
    const write = term.write.bind(term);
    term.write = (chunk, callback) => {
      const started = performance.now();
      const sample = {data: chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk, lag: -1};
      state.writes.push(sample);
      write(chunk, () => {
        sample.lag = performance.now() - started;
        callback?.();
      });
    };
    let last = performance.now();
    const record = (now: number) => {
      if (state.frames.length < 36_000) state.frames.push(now - last);
      last = now;
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
  }, size);
}

/** Example: snapshot(page) captures parser state independently of screenshots. */
export function snapshot(page: Page) {
  return page.evaluate(() => {
    const {term, writes, frames} = globalThis.__baudProbe;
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
export function parsedThrough(page: Page, offset: number) {
  return page.evaluate((target) => {
    const {writes} = globalThis.__baudProbe;
    const text = writes
      .filter((sample) => sample.lag >= 0)
      .map((sample) => sample.data)
      .join('');
    return new TextEncoder().encode(text).length >= target;
  }, offset);
}

/** Example: resetProbe(page) starts a new independent trace. */
export function resetProbe(page: Page) {
  return page.evaluate(() => {
    const probe = globalThis.__baudProbe;
    probe.term.reset();
    probe.writes.length = 0;
    probe.frames.length = 0;
  });
}

/** Example: countWrites(page) observes delivery during a screenshot. */
export function countWrites(page: Page) {
  return page.evaluate(() => globalThis.__baudProbe.writes.length);
}

/** Example: corruptCell(page) deliberately overwrites the first cell after measurement. */
export function corruptCell(page: Page) {
  return page.evaluate(() => new Promise<void>((resolve) => globalThis.__baudProbe.term.write('\x1B[H!', resolve)));
}

/** Example: readFontOptions(page) returns the mounted terminal's CSS font settings. */
export function readFontOptions(page: Page) {
  return page.evaluate(() => {
    const {fontFamily, fontSize} = globalThis.__baudProbe.term.options;
    return {fontFamily, fontSize};
  });
}
