/** @file Exercise the packaged restore probe without Electron or real timers. */
import {expect, test} from 'bun:test';
import {createSummaryWindowProbe} from '../e2e/terminal-restore-probe';

const createTrace = () => {
  const trace: {kind: string}[] = [];
  let clock = 0;
  const probe = createSummaryWindowProbe(
    async () => [...trace],
    1000,
    () => clock
  );
  return (time: number, kind?: string) => {
    clock = time;
    if (kind) trace.push({kind});
    return probe();
  };
};

test('late summaries restart the reporting interval even at the old deadline', async () => {
  const check = createTrace();
  expect(await check(0, 'summary')).toBe(false);
  expect(await check(999, 'summary')).toBe(false);
  expect(await check(1000)).toBe(false);
  expect(await check(1999, 'summary')).toBe(false);
  expect(await check(2998, 'barrier')).toBe(false);
  expect(await check(2999)).toBe(true);
});

test('a trace without summaries needs no pause event before restoring', async () => {
  const check = createTrace();
  expect(await check(999, 'barrier')).toBe(false);
  expect(await check(1000)).toBe(true);
});
