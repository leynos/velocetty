/** @file Control the shell redirect race and keep PTY failures safe for CI logs. */
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {lastStage} from '../runtime-smoke/packaged-progress';
import {readPtySize} from '../runtime-smoke/packaged-size';

test('the size reader reopens the empty redirect after Bash creates it', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'pty-redirect-'));
  try {
    const redirect = path.join(home, 'resized');
    const observed = await readPtySize({
      grid: async () => '17 76',
      redirect: async () => redirect,
      wait: async (ready, timeout) => {
        expect(timeout).toBe(30_000);
        expect(await ready()).toBe(false);
        await writeFile(redirect, '');
        expect(await ready()).toBe(false);
        await writeFile(redirect, '17 ');
        expect(await ready()).toBe(false);
        await writeFile(redirect, '17 76\n');
        expect(await ready()).toBe(true);
      }
    });
    expect(observed).toBe('17 76');
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});

test('the parser keeps the last recognized stage without copying child output', () => {
  for (const stage of [
    'launch',
    'renderer',
    'prompt',
    'initial stty',
    'native resize',
    'resized stty',
    'exit',
    'cleanup'
  ]) {
    const stdout = `PTY stage: launch\nPTY stage: ${stage}\nPTY stage: /private/home\nsecret\n`;
    expect(lastStage({stdout, stderr: 'private'})).toBe(stage);
  }
  expect(lastStage({stdout: 'PTY stage: prompt and user output'})).toBe('supervisor');
  expect(lastStage(new Error('/private/path'))).toBe('supervisor');
});

test.each(['16 57', '16 60'])('a startup refit discards %s within the original deadline', async (intermediate) => {
  const home = await mkdtemp(path.join(tmpdir(), 'pty-refit-'));
  try {
    let grid = '16 57';
    const attempts: number[] = [];
    const observed = await readPtySize({
      grid: async () => grid,
      redirect: async (attempt) => {
        attempts.push(attempt);
        const filename = path.join(home, String(attempt));
        await writeFile(filename, `${attempt === 0 ? intermediate : grid}\n`);
        grid = '16 62';
        return filename;
      },
      wait: async (ready, timeout) => {
        expect(timeout).toBe(30_000);
        const duringRefit = await ready();
        expect(duringRefit).toBe(false);
        expect(await ready()).toBe(true);
      }
    });
    expect(attempts).toEqual([0, 1]);
    expect(observed).toBe('16 62');
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});

test('a PTY mismatch on a steady grid fails immediately', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'pty-mismatch-'));
  try {
    const filename = path.join(home, 'size');
    await writeFile(filename, '16 57\n');
    await expect(
      readPtySize({
        grid: async () => '16 62',
        redirect: async () => filename,
        wait: async (ready) => {
          await ready();
        }
      })
    ).rejects.toThrow('PTY and terminal dimensions disagree');
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});
