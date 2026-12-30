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
    const observed = await readPtySize(redirect, async (ready, timeout) => {
      expect(timeout).toBe(30_000);
      expect(await ready()).toBe(false);
      await writeFile(redirect, '');
      expect(await ready()).toBe(false);
      await writeFile(redirect, '17 ');
      expect(await ready()).toBe(false);
      await writeFile(redirect, '17 76\n');
      expect(await ready()).toBe(true);
    });
    expect(observed).toBe('17 76');
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});

test('each packaged stage survives the supervisor without copying the child output', () => {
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
