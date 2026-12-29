/** @file Preserve the pre-existing active-final-line reflow loss as a control. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import type {Probe} from '../launch';
import {snapshot} from '../probe';
import {initialColumns, initialRows, logicalLines, noSentinelBytes, primaryParagraphs} from './oracle';

const settle = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );

/** Example: runNoSentinelControl(probe) records the known loss. */
export async function runNoSentinelControl({page, destination, revision, actual, build}: Probe) {
  await writeFile(path.join(destination, 'reflow.ansi'), noSentinelBytes);
  await page.evaluate(
    ({columns, rows}) => {
      const term = globalThis.__baudProbe.term;
      term.resize(columns, rows);
      term.reset();
    },
    {columns: initialColumns, rows: initialRows}
  );
  await page.evaluate(
    (bytes) => new Promise<void>((resolve) => globalThis.__baudProbe.term.write(new Uint8Array(bytes), resolve)),
    [...noSentinelBytes]
  );
  await settle(page);
  const original = await snapshot(page);
  await page
    .locator('.term_active .xterm-screen')
    .first()
    .screenshot({path: path.join(destination, 'original.png')});
  await page.evaluate((rows) => globalThis.__baudProbe.term.resize(9, rows), initialRows);
  await settle(page);
  const narrowed = await snapshot(page);
  await page
    .locator('.term_active .xterm-screen')
    .first()
    .screenshot({path: path.join(destination, 'narrowed.png')});
  const before = logicalLines(original.lines);
  const after = logicalLines(narrowed.lines);
  const expected = primaryParagraphs.slice(0, -1);
  const knownLoss = [...expected.slice(0, -1), 'TAIL123459'];
  const isKnownGap =
    JSON.stringify(before) === JSON.stringify(expected) && JSON.stringify(after) === JSON.stringify(knownLoss);
  await writeFile(
    path.join(destination, 'report.json'),
    JSON.stringify(
      {
        status: isKnownGap ? 'known-baseline-gap' : 'changed-baseline',
        revision,
        actual,
        build,
        digest: createHash('sha256').update(noSentinelBytes).digest('hex'),
        before,
        after,
        expected
      },
      null,
      2
    )
  );
  if (!isKnownGap) throw new Error('No-sentinel control changed: review before interpreting the reflow comparison');
}
