/** @file Pin the Windows batch startup command used by the weekly package smoke. */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {shellProof} from '../e2e/weekly-smoke-proof';
import {windowsPtyStartup, writeWindowsPtyStartup} from '../e2e/weekly-smoke-windows';

test('the Windows startup probe leaves one absolute batch path for node-pty to quote and writes CRLF', () => {
  const profileHome = String.raw`C:\Users\Example User\AppData\Local\Temp\weekly smoke`;
  const startup = windowsPtyStartup(profileHome);
  const scriptPath = path.win32.join(profileHome, 'weekly-startup.cmd');

  expect(startup.scriptPath).toBe(scriptPath);
  expect(startup.markerPath).toBe(path.win32.join(profileHome, 'weekly-started'));
  expect(startup.shell).toBe('cmd.exe');
  expect(startup.shellArgs).toEqual(['/d', '/k', scriptPath]);
  expect(startup.shellArgs).toHaveLength(3);
  expect(startup.scriptContents).toBe('@cd /d "%~dp0" || exit /b 1\r\n@echo started > weekly-started\r\n');
});

test.skipIf(process.platform !== 'win32')(
  'cmd.exe runs the startup probe from a profile path containing spaces',
  async () => {
    const profileHome = await fs.mkdtemp(path.join(tmpdir(), 'weekly smoke profile-'));
    try {
      const startup = await writeWindowsPtyStartup(profileHome);
      const command = spawnSync('cmd.exe', ['/d', '/c', startup.scriptPath], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true
      });
      const commandSucceeded = command.error === undefined && command.status === 0;
      expect(commandSucceeded).toBe(true);
      if (!commandSucceeded) return;

      const marker = await fs.readFile(startup.markerPath, 'utf8').then(
        (contents) => contents.trim(),
        () => null
      );
      expect(marker).toBe('started');
    } finally {
      await fs.rm(profileHome, {recursive: true, force: true});
    }
  }
);

test('a proof poll observes the completed shell write after missing and empty states', async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'weekly-proof-'));
  const file = path.join(home, 'weekly-ok');
  const ready = shellProof(file);
  try {
    expect(await ready()).toBe(false);
    await fs.writeFile(file, '');
    expect(await ready()).toBe(false);
    await fs.writeFile(file, 'unexpected');
    expect(await ready()).toBe(false);
    await fs.writeFile(file, 'ready \r\n');
    expect(await ready()).toBe(true);
  } finally {
    await fs.rm(home, {recursive: true, force: true});
  }
});
