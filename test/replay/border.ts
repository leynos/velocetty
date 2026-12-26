/** @file Delayed-wrap comparison at the last viewport or scrolling-region cell. */
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {liveContexts} from './contexts';

const actions = {print: 'x', return: '\r', left: '\x1B[D', erase: '\x1B[K'};
type Action = keyof typeof actions;
type Trial = {cols: number; rows: number; region: boolean; wrap: boolean; action: Action};

function expectedX({cols, action}: Trial, scroll: boolean) {
  const columns = {left: cols - 2, return: 0, erase: cols, print: cols};
  return scroll ? 1 : columns[action];
}

/** Example: printing after the right margin moves the guard marker up exactly one row. */
export function borderTrace(trial: Trial) {
  const {cols, rows, region, wrap, action} = trial;
  const bottom = region ? rows - 1 : rows;
  const guards = region ? '\x1B[1;1HTOP\x1B[' + rows + ';1HEND\x1B[2;' + bottom + 'r' : '';
  const prefix =
    guards + '\x1B[?7' + (wrap ? 'h' : 'l') + '\x1B[' + (bottom - 1) + ';1HM\x1B[' + bottom + ';' + cols + 'HX';
  const scroll = wrap && action === 'print';
  function checkpoint(scrolled: boolean, x: number) {
    return {
      x,
      y: bottom - 1,
      wrapped: scrolled,
      base: scrolled && !region ? 1 : 0,
      marker: bottom - 2 - Number(scrolled),
      guards: region ? ['TOP', 'END'] : []
    };
  }
  return [
    {name: 'margin', input: prefix, expected: checkpoint(false, cols)},
    {name: action, input: actions[action], expected: checkpoint(scroll, expectedX(trial, scroll))}
  ];
}

async function observe(page: Page, trial: Trial) {
  return page.evaluate(
    async ({steps, trial: settings}) => {
      const {term, writes} = globalThis.__baudProbe;
      // Isolate parser semantics from asynchronous application refits.
      const resize = term.resize;
      term.resize(settings.cols, settings.rows);
      term.resize = () => {};
      try {
        term.reset();
        writes.length = 0;
        const results = [];
        for (const {input} of steps) {
          await new Promise<void>((resolve) => term.write(input, resolve));
          const buffer = term.buffer.active;
          const text = (y: number) => buffer.getLine(buffer.baseY + y)?.translateToString(true);
          const visible = Array.from({length: settings.rows}, (_, index) => text(index));
          results.push({
            x: buffer.cursorX,
            y: buffer.cursorY,
            wrapped: buffer.getLine(buffer.baseY + buffer.cursorY)?.isWrapped,
            base: buffer.baseY,
            marker: visible.indexOf('M'),
            guards: settings.region ? [text(0), text(settings.rows - 1)] : []
          });
        }
        return results;
      } finally {
        term.resize = resize;
      }
    },
    {steps: borderTrace(trial), trial}
  );
}

function* cases() {
  for (const [cols, rows] of [
    [80, 24],
    [81, 25]
  ] as const) {
    yield* variations(cols, rows);
  }
}

function* variations(cols: number, rows: number) {
  for (const region of [true, false]) {
    for (const wrap of [true, false]) {
      for (const action of ['print', 'return', 'left', 'erase'] as const) yield {cols, rows, region, wrap, action};
    }
  }
}

/** Example: one pass checks 32 trials and 64 distinct checkpoints. */
export async function runBorder(page: Page, destination: string, passes: number, requested?: string) {
  const backend = await detectBackend(page);
  if (requested) assert.equal(backend.toLowerCase(), requested);
  const trials = [];
  for (let pass = 0; pass < passes; pass += 1) {
    for (const trial of cases()) {
      const {trace, observed} = await checkTrial(page, destination, backend, trial);
      if (pass === 0) trials.push({trial, trace, observed});
    }
  }
  await writeFile(path.join(destination, 'border.json'), JSON.stringify({backend, passes, trials}));
  console.log(backend, passes, trials.length);
}

async function hasDomRows(page: Page) {
  return (await page.locator('.xterm-rows').count()) > 0;
}

async function detectBackend(page: Page) {
  const contexts = await liveContexts(page);
  if (contexts > 0) return 'WebGL';
  if (await hasDomRows(page)) return 'DOM';
  assert.ok(await page.locator('.xterm-screen canvas').count(), 'No terminal renderer mounted');
  return 'Canvas';
}

async function checkTrial(page: Page, destination: string, backend: string, trial: Trial) {
  const trace = borderTrace(trial);
  const observed = await observe(page, trial);
  try {
    assert.deepEqual(
      observed,
      trace.map((step) => step.expected)
    );
  } catch (error) {
    await writeFile(path.join(destination, 'difference.json'), JSON.stringify({backend, trial, trace, observed}));
    await page.screenshot({path: path.join(destination, 'difference.png')});
    throw error;
  }
  return {trace, observed};
}
