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
type Probe = {
  term: Terminal;
  inject: Terminal['write'];
  writes: WriteSample[];
  frames: number[];
  uninstall(): void;
};
export type ProbeClock = {kind: 'performance'} | {kind: 'sequence'; values: readonly number[]};
export type ProbeUninstall = () => Promise<void>;

const DEFAULT_CLOCK: ProbeClock = {kind: 'performance'};

// Each replay owns an isolated Electron profile and renderer. Playwright
// serializes callbacks across that process boundary, so a Node closure cannot
// hold the terminal through tab changes. The renderer-local __baudProbe exists
// from installProbe until its returned uninstaller runs or the page closes.
// Only publishProbeInPage publishes it; reads use withProbe and release handles.
declare global {
  var __baudProbe: Probe;
}

/**
 * Example: `const uninstall = await installProbe(page); await uninstall()`
 * restores the xterm writer and stops frame sampling.
 */
export async function installProbe(
  page: Page,
  size: {columns: number; rows: number} | null = manifest.geometry,
  clock: ProbeClock = DEFAULT_CLOCK
): Promise<ProbeUninstall> {
  await installTerminalObserver(page);
  await prepareProbe(page, size, clock);
  return createUninstaller(page);
}

async function prepareProbe(page: Page, size: {columns: number; rows: number} | null, clock: ProbeClock) {
  try {
    await page.evaluate(publishProbeInPage, clock);
    if (size) await page.evaluate(resizeProbeInPage, size);
    await resetProbe(page);
  } catch (error) {
    await cleanUpFailedSetup(page, error);
  }
}

async function cleanUpFailedSetup(page: Page, error: unknown): Promise<never> {
  if (page.isClosed()) throw error;
  try {
    await page.evaluate(uninstallProbeInPage);
  } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], 'Replay probe setup and cleanup both failed');
  }
  throw error;
}

function createUninstaller(page: Page): ProbeUninstall {
  let isInstalled = true;
  const onPageClose = () => {
    isInstalled = false;
  };
  page.once('close', onPageClose);

  return async () => {
    if (!isInstalled) return;
    isInstalled = false;
    page.off('close', onPageClose);
    if (!page.isClosed()) await page.evaluate(uninstallProbeInPage);
  };
}

/** Resize the installed page probe without relying on a module closure. */
function resizeProbeInPage(size: {columns: number; rows: number}) {
  if (!Object.hasOwn(globalThis, '__baudProbe')) throw new Error('Replay probe not installed');
  globalThis.__baudProbe.term.resize(size.columns, size.rows);
}

/** Stop the page-owned recorder and restore its original terminal method. */
function uninstallProbeInPage() {
  if (Object.hasOwn(globalThis, '__baudProbe')) globalThis.__baudProbe.uninstall();
}

/**
 * Example: `page.evaluate(publishProbeInPage, {kind: 'performance'})` installs
 * a page-owned observer whose timestamps use the selected browser clock.
 */
export function publishProbeInPage(clock: ProbeClock) {
  const capture = globalThis.__velocettyRestoreCapture;
  if (!capture) throw new Error('No active terminal');
  if (Object.hasOwn(globalThis, '__baudProbe')) throw new Error('Replay probe already installed');
  // SAFETY: installTerminalObserver reads term from the mounted component; the
  // capture type omits xterm's write method, but the runtime value is xterm.
  const term = capture.terminal as Terminal;
  const sequence = clock.kind === 'sequence' ? clock.values : undefined;
  let sequenceIndex = 0;
  const now = () => {
    if (sequence === undefined) return globalThis.performance.now();
    const value = sequence.at(sequenceIndex);
    if (value === undefined) throw new Error('Replay probe clock sequence exhausted');
    sequenceIndex += 1;
    return value;
  };

  class ProbeRecorder {
    private readonly originalWrite: Terminal['write'];
    private readonly previousDescriptor: PropertyDescriptor | undefined;
    private readonly wrappedWrite: Terminal['write'];
    private isInstalled = true;
    private last: number;
    private pendingFrame: number | null = null;
    private readonly frameLimit = 36_000;
    readonly state: Probe;

    constructor(
      private readonly terminal: Terminal,
      private readonly readNow: () => number
    ) {
      this.previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
      this.originalWrite = terminal.write;
      this.last = readNow();
      this.state = {
        term: terminal,
        inject: this.originalWrite.bind(terminal),
        writes: [],
        frames: [],
        uninstall: () => this.uninstall()
      };
      this.wrappedWrite = this.wrapWrite();
    }

    install() {
      try {
        globalThis.__baudProbe = this.state;
        this.terminal.write = this.wrappedWrite;
        this.pendingFrame = requestAnimationFrame(this.recordFrame);
      } catch (error) {
        this.uninstall();
        throw error;
      }
    }

    private recordFrame = () => {
      this.pendingFrame = null;
      if (!this.isInstalled) return;
      const current = this.readNow();
      this.state.frames.push(current - this.last);
      this.last = current;
      if (this.state.frames.length < this.frameLimit) {
        this.pendingFrame = requestAnimationFrame(this.recordFrame);
      }
    };

    private wrapWrite(): Terminal['write'] {
      return (chunk, callback) => {
        const started = this.readNow();
        const data = chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk;
        const sample = {data, lag: -1};
        this.state.writes.push(sample);
        this.originalWrite.call(this.terminal, chunk, () => {
          sample.lag = this.readNow() - started;
          callback?.();
        });
      };
    }

    private uninstall() {
      if (!this.isInstalled) return;
      this.isInstalled = false;
      if (this.pendingFrame !== null) cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = null;
      if (this.terminal.write === this.wrappedWrite) this.terminal.write = this.originalWrite;
      if (!Object.hasOwn(globalThis, '__baudProbe') || globalThis.__baudProbe !== this.state) return;
      if (this.previousDescriptor) Object.defineProperty(globalThis, '__baudProbe', this.previousDescriptor);
      else Reflect.deleteProperty(globalThis, '__baudProbe');
    }
  }

  new ProbeRecorder(term, now).install();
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
