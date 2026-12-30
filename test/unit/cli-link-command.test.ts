/** @file Check literal POSIX arguments with disposable fixtures and no elevation. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, readlink, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cliLinkCommand, installLinuxLink, installMacLink} from '../../app/utils/cli-link-command';

test('both CLI paths are individually quoted', () => {
  expect(cliLinkCommand('/Applications/Hyper App', '/usr/local/bin/hyper')).toBe(
    "ln -sf '/Applications/Hyper App' '/usr/local/bin/hyper'"
  );
});

test.skipIf(process.platform === 'win32')(
  'the elevated command preserves both arguments through the system shell',
  () => {
    for (const name of ["A'B", 'a "quoted" path', '$HOME & (test)', 'a\nb', 'asterisk*', String.raw`path\segment`]) {
      const source = '/Applications/' + name + '/bin/hyper';
      const destination = '/usr/local/' + name + '/hyper';
      const command = cliLinkCommand(source, destination);
      const result = execFileSync('/bin/sh', ['-c', `ln() { printf '%s\\0' "$@"; }\n${command}`], {encoding: 'utf8'});
      expect(result.split('\0')).toEqual(['-sf', source, destination, '']);
    }
  }
);

test.skipIf(process.platform !== 'linux')(
  'the Linux helper receives literal paths as separate process arguments',
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cli-link-'));
    const helper = path.join(directory, 'record args');
    try {
      await writeFile(helper, '#!/bin/sh\nprintf "%s\\0" "$@" > "$0.args"\n', {mode: 0o700});
      const source = '/opt/A \'quoted\' $HOME "App"/hyper';
      const destination = '/usr/local/back\\slash & *\nname/hyper';
      await installLinuxLink(source, destination, helper);
      const recorded = await readFile(helper + '.args', 'utf8');
      expect(recorded.split('\0')).toEqual(['/usr/bin/ln', '-sf', source, destination, '']);
    } finally {
      await rm(directory, {recursive: true, force: true});
    }
  }
);

test.skipIf(process.platform === 'win32')(
  'the macOS helper receives two paths and a fixed working directory',
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cli-mac-'));
    const helper = path.join(directory, 'record args');
    try {
      await writeFile(helper, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@" > "$0.args"\n', {mode: 0o700});
      const source = "/Applications/A 'quoted' App/hyper";
      const destination = '/usr/local/bin/hyper';
      await installMacLink(source, destination, helper);
      const raw = await readFile(helper + '.args', 'utf8');
      const recorded = raw.split('\0');
      expect(recorded).toEqual(['/', '-e', expect.any(String), source, destination, '']);
      expect(recorded[2]).toContain('quoted form of (item 1 of argv)');
      expect(recorded[2]).toContain('quoted form of (item 2 of argv)');
      expect(recorded[2]).toContain(
        'do shell script ("/bin/ln -sf " & sourcePath & " " & destinationPath) with administrator privileges'
      );
      if (process.platform === 'darwin') await verifyMacLink(recorded[2], directory);
      expect(recorded[2]).not.toContain(source);
    } finally {
      await rm(directory, {recursive: true, force: true});
    }
  }
);

/** Run the captured script on disposable paths without requesting authorization. */
async function verifyMacLink(script: string, directory: string) {
  const source = path.join(directory, "App's executable");
  const destination = path.join(directory, "User's link");
  await writeFile(source, 'fixture');
  const local = script.replace(' with administrator privileges', '');
  expect(local).not.toContain('administrator privileges');
  execFileSync('/usr/bin/osascript', ['-e', local, source, destination], {cwd: '/'});
  expect(await readlink(destination)).toBe(source);
}
