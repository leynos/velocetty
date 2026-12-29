/** @file Exercise the renderer clock, notification sampling and image writer without Electron. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {measure, snapshot, submit, pace, observeRenders} from '../replay/recap/measure';
import {recap} from '../replay/recap/frames';
import {sample, subscribe, collect} from '../replay/recap/pictures';
import {evidence} from '../replay/recap/evidence';

import {fakeDriver, identity} from './recap-fakes';
import {clearScreenAndCheckWrap} from '../replay/recap/wrap-restore';

test('read modes between split writes and after release on the injected pacing clock', async () => {
  const {driver, disposed} = fakeDriver();
  const result = await measure({driver, frames: recap().slice(0, 2), rate: 10});
  expect(result.submitted).toEqual([0, 1, 100, 101]);
  expect(result.parsed).toEqual([1, 2, 101, 102]);
  expect(result.renders.map((render) => render.time)).toEqual(result.parsed);
  for (const state of result.states) {
    expect(state).toMatchObject({wrapDuringPaint: false, wrap: true, synchronized: true, released: true});
    expect(state.rows[0].cells).toHaveLength(28);
  }
  expect(disposed()).toBe(true);
});

test('sample and collect keep a local clock and leave persistence to the caller', async () => {
  const events: string[] = [];
  const writer = evidence({...identity, destination: 'unused'}, async (file) => {
    events.push(file);
  });
  const base64 = await sample(
    async () => {
      events.push('settle');
    },
    async () => Buffer.from('test').toString('base64')
  );
  let time = 75;
  const session = subscribe({
    now: () => time,
    begin: (accept) => {
      time += 3;
      accept(base64);
    },
    end: () => {
      events.push('end');
    }
  });
  const images = collect(session);
  expect(images).toEqual([{time: 3, base64}]);
  expect(events).toEqual(['settle', 'end']);
  await Promise.all([writer.saveImage(base64), writer.saveImage(base64)]);
  expect(events).toHaveLength(3);
});

test('identical images persist once under their SHA-256 filename', async () => {
  const destination = await mkdtemp(path.join(tmpdir(), 'recap-images-'));
  try {
    let writes = 0;
    const writer = evidence({destination, ...identity}, async (file, data) => {
      writes++;
      await writeFile(file, data);
    });
    const hash = await writer.saveImage('dGVzdA==');
    expect(hash).toBe('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08');
    await writer.saveImage('dGVzdA==');
    expect(writes).toBe(1);
    expect(await readdir(destination)).toEqual([`${hash}.png`]);
    expect(await readFile(path.join(destination, `${hash}.png`), 'utf8')).toBe('test');
  } finally {
    await rm(destination, {recursive: true, force: true});
  }
});

const smallFrames = recap()
  .slice(0, 2)
  .map((frame) => ({...frame, cols: 3, lines: ['abc', 'def']}));
const firstRow = [
  {chars: 'A', width: 1, fg: 100, bg: null},
  {chars: 'B', width: 2, fg: null, bg: 201},
  {chars: 'C', width: 1, fg: null, bg: null}
];
const secondRow = [
  {chars: 'D', width: 1, fg: 103, bg: 203},
  {chars: 'E', width: 2, fg: 104, bg: 204},
  {chars: 'F', width: 1, fg: 105, bg: 205}
];

test('unpaced snapshots preserve every cell and the buffer changes without a timer', async () => {
  const {driver, sizes, writes, delays} = fakeDriver();
  const {states, submitted, parsed, renders} = await measure({driver, frames: smallFrames, rate: 0});
  expect(sizes).toEqual([[3, 2]]);
  expect(delays).toEqual([]);
  expect(submitted).toEqual([0, 1, 2, 3]);
  expect(parsed).toEqual([1, 2, 3, 4]);
  expect(renders.map((event) => event.stamp)).toEqual(['0', '0', '1', '1']);
  expect(writes).toEqual(smallFrames.flatMap((frame) => [frame.start, frame.end]));
  expect(states[0]).toMatchObject({baseY: 0, cursorX: 2, cursorY: 0, type: 'alternate'});
  expect(states[1]).toMatchObject({baseY: 1, cursorX: 1, cursorY: 1, type: 'normal'});
  expect(states[0].rows).toEqual([
    {wrapped: true, cells: firstRow},
    {wrapped: false, cells: secondRow}
  ]);
  expect(states[1].rows).toEqual([
    {wrapped: false, cells: firstRow},
    {wrapped: true, cells: secondRow}
  ]);
});

test('snapshot reads cell attributes without writing or resizing', () => {
  const {driver, writes, sizes} = fakeDriver();
  driver.term.cols = 3;
  driver.term.rows = 2;
  const state = snapshot(driver.term);
  expect(state.rows[0].cells).toEqual(firstRow);
  expect(writes).toEqual([]);
  expect(sizes).toEqual([]);
});

for (const [fault, expected] of [
  ['ignore-sync', {synchronized: false}],
  ['stuck-sync', {released: false}],
  ['wrap-during-paint', {wrapDuringPaint: true}],
  ['wrap-disabled', {wrap: false}]
] as const) {
  test(`measure observes the actual ${fault} mode`, async () => {
    const {driver} = fakeDriver(fault);
    const result = await measure({driver, frames: smallFrames, rate: 0});
    for (const state of result.states) expect(state).toMatchObject(expected);
  });
}

test('the observer stops independently of split writes and pacing', async () => {
  const {driver, delays} = fakeDriver();
  const {term, now} = driver;
  const listener = observeRenders(term, now);
  await pace(driver, 1, 20);
  const frame = await submit(term, now, smallFrames[0]);
  expect(frame.start).toEqual({submitted: 50, parsed: 51});
  expect(frame.end).toEqual({submitted: 51, parsed: 52});
  listener.dispose();
  await submit(term, now, smallFrames[1]);
  expect(listener.renders).toEqual([
    {stamp: '0', time: 51},
    {stamp: '0', time: 52}
  ]);
  await pace(driver, 0, 20);
  await pace(driver, 1, 0);
  expect(delays).toEqual([50]);
});

for (const [wrapped, text, expected] of [
  [true, '!', true],
  [false, '!', false],
  [true, 'ignored', false]
] as const) {
  test(`clearing the screen checks wrap flag ${wrapped} and marker ${text}`, async () => {
    const {driver, writes} = fakeDriver();
    const line = driver.term.buffer.active.getLine(1);
    if (!line) throw new Error('Expected fake line');
    driver.term.buffer.active.getLine = (y) =>
      y === 1 ? {...line, isWrapped: wrapped, translateToString: () => text} : undefined;
    expect(await clearScreenAndCheckWrap(driver)).toEqual({cleared: true, wrapped: expected});
    expect(writes).toEqual(['\x1B[2J\x1B[Hxxxxxxxxxx!']);
  });
}
