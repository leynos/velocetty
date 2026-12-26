/** @file Check literal POSIX arguments without invoking sudo or modifying links. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {cliLinkCommand} from '../../app/utils/cli-link-command';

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
