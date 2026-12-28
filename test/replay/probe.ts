/** @file Measure input delivered to xterm and capture cells after parser callbacks. */
import type {Terminal} from '@xterm/xterm';
import type {Page} from 'playwright';
import {capture} from '../e2e/terminal-restore-probe';

type WriteSample = {data: string; lag: number};
declare global {
  var __baudProbe: {term: Terminal; paints: number; writes: WriteSample[]; frames: number[]};
}

/** Example: installProbe(page) observes the original terminal across tab changes. */
export async function installProbe(page: Page) {
  await capture.install(page);
  await page.evaluate(() => {
    const terminal: unknown = globalThis.__velocettyRestoreCapture?.terminal;
    if (!terminal) throw new Error('No active terminal');
    // SAFETY: The existing restore fixture returns a mounted xterm instance.
    const term = terminal as Terminal;
    const state: typeof globalThis.__baudProbe = {term, paints: 0, writes: [], frames: []};
    globalThis.__baudProbe = state;
    term.resize(12, 4);
    term.reset();
    term.onRender(() => {
      state.paints += 1;
    });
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
  });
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
          cell.isInverse()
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
