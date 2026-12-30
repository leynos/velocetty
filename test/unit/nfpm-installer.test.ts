/** @file Verify that an untrusted package download cannot replace the installed nFPM. */
import {expect, test} from 'bun:test';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

async function createDownload(cwd: string) {
  const fixture = '#!/bin/sh\necho fixture\n';
  await writeFile(path.join(cwd, 'nfpm'), fixture);
  expect(Bun.spawnSync(['tar', '-czf', 'fixture.tar.gz', 'nfpm'], {cwd}).success).toBe(true);
  await writeFile(path.join(cwd, 'curl'), '#!/bin/sh\nfor arg do output=$arg; done\ncp fixture.tar.gz "$output"\n', {
    mode: 0o755
  });
  return fixture;
}

test.skipIf(process.platform !== 'linux')('rejects a mismatched nFPM digest before extraction', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'nfpm-test-'));
  try {
    const installed = path.join(cwd, 'target/bin/nfpm');
    const original = '#!/bin/sh\necho original\n';
    await mkdir(path.dirname(installed), {recursive: true});
    await writeFile(installed, original, {mode: 0o755});
    await createDownload(cwd);
    // A valid archive makes an accidental extraction observable even if the
    // installer later reports the mismatch and restores the old executable.
    await writeFile(path.join(cwd, 'tar'), '#!/bin/sh\ntouch "$MARKER"\nexit 1\n', {mode: 0o755});
    const result = Bun.spawnSync(['sh', path.resolve('bin/install-nfpm.sh')], {
      cwd,
      env: {
        ...process.env,
        MARKER: path.join(cwd, 'extracted'),
        PATH: cwd + path.delimiter + process.env.PATH,
        LC_ALL: 'C'
      }
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout.toString()).toContain('FAILED');
    expect(await readFile(installed, 'utf8')).toBe(original);
    expect(Bun.spawnSync([installed], {cwd}).stdout.toString()).toBe('original\n');
    await expect(readFile(path.join(cwd, 'extracted'))).rejects.toMatchObject({code: 'ENOENT'});
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
});

test.skipIf(process.platform !== 'linux')('installs the executable from a matching archive', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'nfpm-success-'));
  try {
    const fixture = await createDownload(cwd);
    const archive = await readFile(path.join(cwd, 'fixture.tar.gz'));
    const digest = new Bun.CryptoHasher('sha256').update(archive).digest('hex');
    // Substitute only in the test copy. Production pins cannot be overridden by the environment.
    const installer = await readFile('bin/install-nfpm.sh', 'utf8');
    await writeFile(path.join(cwd, 'install.sh'), installer.replaceAll(/digest=[a-f0-9]{64}/g, `digest=${digest}`));
    const env = {...process.env, PATH: cwd + path.delimiter + process.env.PATH};
    expect(Bun.spawnSync(['sh', 'install.sh'], {cwd, env}).success).toBe(true);
    const executable = path.join(cwd, 'target/bin/nfpm');
    expect(await readFile(executable, 'utf8')).toBe(fixture);
    expect(Bun.spawnSync([executable], {cwd}).stdout.toString()).toBe('fixture\n');
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
});
