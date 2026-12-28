/**
 * @file Measure input delivered to xterm and capture cells after parser callbacks.
 * run.ts and recovery.ts share the mounted terminal from terminal-restore-probe.ts
 * so measurements survive surface changes.
 */
import type {Terminal} from 'xterm';
import type {Page} from 'playwright';
import {installTerminalObserver} from '../e2e/terminal-restore-probe';
import manifest from './fixtures/synthetic-v1/manifest.json';

type WriteSample = {data: string; lag: number};
type Probe = {term: Terminal; inject: Terminal['write']; writes: WriteSample[]; frames: number[]};
// Each replay owns an isolated Electron profile and renderer. Playwright
// serializes callbacks across that process boundary, so a Node closure cannot
// hold the terminal through tab changes. Only publishProbe publishes this
// renderer-local value. Reads use withProbe and release its handle afterwards.
declare global {
  var __baudProbe: Probe;
}

/** Example: installProbe(page) observes the original terminal across tab changes. */
export async function installProbe(page: Page, size: {columns: number; rows: number} | null = manifest.geometry) {
  await installTerminalObserver(page);
  await publishProbe(page);
  if (size) await resizeProbeTerminal(page, size);
  await resetProbe(page);
}

/** Example: apply the pinned grid only for fixed-size replay scenarios. */
async function resizeProbeTerminal(page: Page, size: {columns: number; rows: number}) {
  await page.evaluate(({columns, rows}) => globalThis.__baudProbe.term.resize(columns, rows), size);
}

/** Publish the observer and bind the original writer once per disposable document. */
async function publishProbe(page: Page) {
  await page.evaluate(() => {
    const terminal: unknown = globalThis.__velocettyRestoreCapture?.terminal;
    if (!terminal) throw new Error('No active terminal');
    // SAFETY: The existing restore fixture returns a mounted xterm instance.
    const term = terminal as Terminal;
    const state: Probe = {term, inject: term.write.bind(term), writes: [], frames: []};
    globalThis.__baudProbe = state;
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

async function withProbe<T>(page: Page, read: (probe: Probe) => T | Promise<T>) {
  const handle = await page.evaluateHandle(() => {
    if (!Object.hasOwn(globalThis, '__baudProbe')) throw new Error('Replay probe not installed');
    return globalThis.__baudProbe;
  });
  try {
    return await handle.evaluate(read);
  } finally {
    await handle.dispose();
  }
}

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
    const text = writes
      .filter((sample) => sample.lag >= 0)
      .map((sample) => sample.data)
      .join('');
    return new TextEncoder().encode(text).length;
  });
  return count >= offset;
}

/** Example: resetProbe(page) starts a new independent trace. */
export function resetProbe(page: Page) {
  return withProbe(page, (probe) => {
    probe.term.reset();
    probe.writes.length = 0;
    probe.frames.length = 0;
  });
}

/** Example: countWrites(page) observes delivery during a screenshot. */
export function countWrites(page: Page) {
  return withProbe(page, ({writes}) => writes.length);
}

/** Example: corruptCell(page) deliberately overwrites the first cell after measurement. */
export function corruptCell(page: Page) {
  return withProbe(page, ({inject}) => new Promise<void>((resolve) => inject('\x1B[H!', resolve)));
}

/** Example: readFontOptions(page) returns the mounted terminal's CSS font settings. */
export function readFontOptions(page: Page) {
  return withProbe(page, ({term}) => {
    const {fontFamily, fontSize} = term.options;
    return {fontFamily, fontSize};
  });
}
