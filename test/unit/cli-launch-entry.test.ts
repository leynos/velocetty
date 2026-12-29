/**
 * @file Verifies the real CLI entry point preserves macOS launch arguments.
 *
 * This is the only end-to-end launch check. It skips non-Darwin platforms
 * because those platforms do not use the Launch Services argument path.
 */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {z} from 'zod';

const repositoryRoot = path.resolve(import.meta.dir, '..', '..');
const cliEntryPoint = path.join(repositoryRoot, 'cli', 'index.ts');
const capturePreload = path.join(import.meta.dir, 'fixtures', 'capture-mac-open.ts');

const capturedLaunchSchema = z.object({file: z.string(), args: z.array(z.string())});

test.skipIf(process.platform !== 'darwin')('passes each CLI path as one literal macOS open argument', () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'velocetty-cli-launch-'));
  const capturePath = path.join(workspace, 'launch.json');
  const fileNames = ['path with spaces, "quotes" and $dollar', "another path, 'quoted' and $value"];
  const filePaths = fileNames.map((fileName) => {
    const filePath = path.join(workspace, fileName);
    writeFileSync(filePath, '');
    return filePath;
  });

  try {
    const result = spawnSync('bun', [`--preload=${capturePreload}`, cliEntryPoint, ...filePaths], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: {...process.env, VELOCETTY_CLI_CAPTURE_PATH: capturePath}
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const captureText = readFileSync(capturePath, 'utf8');
    const captureData: unknown = JSON.parse(captureText);
    const capturedLaunch = capturedLaunchSchema.parse(captureData);
    expect(capturedLaunch).toEqual({
      file: '/usr/bin/open',
      args: ['-b', 'co.zeit.hyper', ...filePaths]
    });
  } finally {
    rmSync(workspace, {force: true, recursive: true});
  }
});
