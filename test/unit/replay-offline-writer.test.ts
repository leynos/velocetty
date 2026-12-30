/**
 * @file Exercise the copied PTY writer with no package cache or dependency resolution.
 * Use a fresh home to catch any package import added to writer.ts or its copied dependencies.
 */
import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {writerLoop} from '../replay/pty-handshake';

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

test.skipIf(process.platform !== 'linux')(
  'a second PTY block stays byte-exact after output translation returns',
  async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'pty-translation-'));
    const output: Buffer[] = [];
    const closed = Promise.withResolvers<void>();
    try {
      await writeFile(path.join(home, 'block'), 'one\r\ntwo');
      await writeFile(path.join(home, 'go'), '');
      // Drive the next request at the polling boundary, with the terminal back
      // in its default cooked output mode. End the loop after two deliveries.
      const driver = `
      set -e
      sleep() {
        if [[ -n "$repeated" ]]; then exit 0; fi
        repeated=yes
        stty opost onlcr
        touch "$HOME/go"
      }
      ${writerLoop}
    `;
      const child = Bun.spawn(['bash', '--noprofile', '--norc', '-c', driver], {
        cwd: home,
        env: {HOME: home, PATH: process.env.PATH},
        timeout: 3000,
        terminal: {
          data: (_, bytes) => output.push(Buffer.from(bytes)),
          exit: () => closed.resolve()
        }
      });
      try {
        expect(await child.exited).toBe(0);
        await closed.promise;
        expect(Buffer.concat(output).toString()).toBe('one\r\ntwoone\r\ntwo');
      } finally {
        child.terminal?.close();
      }
    } finally {
      await rm(home, {recursive: true, force: true});
    }
  }
);
