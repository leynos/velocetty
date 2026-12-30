/**
 * @file Parse the seeded kmug summary for fixtures.test.ts and the live runner.
 * Reject skipped demos even when a minimal build exits successfully.
 */
const demos = ['keller', 'mojibake', 'uniblock', 'grid'];

function readCount(name: string, row?: string[]) {
  if (!row || /FAILED|SKIPPED|ABORTED/.test(row.join(' '))) throw new Error(`Incomplete Notcurses demo: ${name}`);
  const frames = Number(row[3]);
  if (!Number.isSafeInteger(frames) || frames <= 0) throw new Error(`Incomplete Notcurses demo: ${name}`);
  return {name, frames};
}

/** Example: a zero-frame Keller indicates a build without image support. */
export function demoFrames(lines: string[]) {
  if (!lines.some((line) => line.startsWith('0 failed renders, 0 failed rasters,'))) {
    throw new Error('Missing or failed Notcurses render statistics');
  }
  const entries = lines.map((line) => line.split(/[│|]/u).map((field) => field.trim()));
  return demos.map((name, index) => {
    const row = entries.find(([number, demo]) => number === String(index + 1) && demo === name);
    return readCount(name, row);
  });
}
