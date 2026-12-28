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

test.skipIf(process.platform !== 'linux')('installs the executable from a matching archive', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'nfpm-success-'));
  try {
    const fixture = '#!/bin/sh\necho fixture\n';
    await writeFile(path.join(cwd, 'nfpm'), fixture);
    expect(Bun.spawnSync(['tar', '-czf', 'fixture.tar.gz', 'nfpm'], {cwd}).success).toBe(true);
    const archive = await readFile(path.join(cwd, 'fixture.tar.gz'));
    const digest = new Bun.CryptoHasher('sha256').update(archive).digest('hex');
    // Substitute only in the test copy. Production pins cannot be overridden by the environment.
    const installer = await readFile('bin/install-nfpm.sh', 'utf8');
    await writeFile(path.join(cwd, 'install.sh'), installer.replaceAll(/digest=[a-f0-9]{64}/g, `digest=${digest}`));
    await writeFile(path.join(cwd, 'curl'), '#!/bin/sh\nfor arg do output=$arg; done\ncp fixture.tar.gz "$output"\n', {
      mode: 0o755
    });
    const env = {...process.env, PATH: cwd + path.delimiter + process.env.PATH};
    expect(Bun.spawnSync(['sh', 'install.sh'], {cwd, env}).success).toBe(true);
    const executable = path.join(cwd, 'target/bin/nfpm');
    expect(await readFile(executable, 'utf8')).toBe(fixture);
    expect(Bun.spawnSync([executable], {cwd}).stdout.toString()).toBe('fixture\n');
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
});
