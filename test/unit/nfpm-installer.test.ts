/** @file Verify that an untrusted package download cannot replace the installed nFPM. */
import {expect, test} from 'bun:test';
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test.skipIf(process.platform !== 'linux')('rejects a mismatched nFPM digest before extraction', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'nfpm-test-'));
  try {
    const curl = path.join(cwd, 'curl');
    await writeFile(curl, '#!/bin/sh\nfor arg do output=$arg; done\nprintf wrong > "$output"\n');
    await chmod(curl, 0o755);
    const result = Bun.spawnSync(['sh', path.resolve('bin/install-nfpm.sh')], {
      cwd,
      env: {...process.env, PATH: cwd + path.delimiter + process.env.PATH, LC_ALL: 'C'}
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout.toString()).toContain('FAILED');
    await expect(readFile(path.join(cwd, 'target/bin/nfpm'))).rejects.toMatchObject({code: 'ENOENT'});
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
});
