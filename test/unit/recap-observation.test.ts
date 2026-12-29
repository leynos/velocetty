/** @file Exercise the renderer clock, notification sampling and image writer without Electron. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {measure, type Driver, type TerminalPort} from '../replay/recap/measure';
import {recap} from '../replay/recap/frames';
import {sample, subscribe, collect} from '../replay/recap/pictures';
import {evidence} from '../replay/recap/evidence';

const identity = {
  actual: 'webgl',
  build: {
    packaged: true,
    artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
    xterm: {generation: '6.0', capabilities: {hasInput: true, hasSynchronizedOutputMode: true}}
  }
} as const;

function fakeDriver() {
  let now = 0;
  let disposed = false;
  const modes = {wraparoundMode: true, synchronizedOutputMode: false};
  const cell = {
    getChars: () => '',
    getWidth: () => 1,
    isFgRGB: () => false,
    isBgRGB: () => false,
    getFgColor: () => 0,
    getBgColor: () => 0
  };
  const line = {isWrapped: false, getCell: () => cell, translateToString: () => '01'};
  let notify: (() => void) | undefined;
  const term: TerminalPort = {
    cols: 10,
    rows: 9,
    modes,
    buffer: {active: {type: 'alternate', cursorX: 2, cursorY: 8, baseY: 0, getLine: () => line}},
    resize: (cols, rows) => {
      term.cols = cols;
      term.rows = rows;
    },
    write: (chunk, done) => {
      modes.synchronizedOutputMode = chunk.startsWith('\x1B[?2026h');
      modes.wraparoundMode = chunk.includes('\x1B[?7h');
      now += 1;
      notify?.();
      done();
    },
    onRender: (listener) => {
      notify = listener;
      return {
        dispose: () => {
          disposed = true;
        }
      };
    }
  };
  const driver: Driver = {
    term,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    settle: async () => {}
  };
  return {driver, disposed: () => disposed};
}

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
    const writer = evidence({destination, ...identity});
    const hash = await writer.saveImage('dGVzdA==');
    expect(hash).toBe('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08');
    await writer.saveImage('dGVzdA==');
    expect(await readdir(destination)).toEqual([`${hash}.png`]);
    expect(await readFile(path.join(destination, `${hash}.png`), 'utf8')).toBe('test');
  } finally {
    await rm(destination, {recursive: true, force: true});
  }
});
