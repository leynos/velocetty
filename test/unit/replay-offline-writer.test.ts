/**
 * @file Exercise the copied PTY writer with no package cache or dependency resolution.
 * Use a fresh home to catch any package import added to writer.ts or its copied dependencies.
 */
import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('the disposable writer emits bytes without auto-install or a populated cache', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'offline-writer-'));
  try {
    const request = {chunks: [{offset: 0, length: 3, atMs: 0}], previousAtMs: 0};
    for (const file of ['writer.ts', 'protocol.ts', 'schedule.ts']) {
      await copyFile(new URL(`../replay/${file}`, import.meta.url), path.join(home, file));
    }
    await writeFile(path.join(home, 'block'), 'abc');
    await writeFile(path.join(home, 'requests'), JSON.stringify(request));
    const child = spawnSync(process.execPath, ['--no-install', 'writer.ts'], {
      cwd: home,
      timeout: 5000,
      encoding: 'utf8',
      env: {...process.env, HOME: home, NODE_PATH: '', BUN_INSTALL_CACHE_DIR: path.join(home, 'empty-cache')}
    });
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe('abc');
    const emissions = await readFile(path.join(home, 'emissions'), 'utf8');
    expect(JSON.parse(emissions)).toMatchObject(request.chunks);
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});
