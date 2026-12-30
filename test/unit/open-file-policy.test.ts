/** @file Verify file classification and permission consumption without Electron or Redux. */
import {expect, test} from 'bun:test';
import {openFileKind} from '../../app/utils/open-file-kind';
import {quoteExecutable} from '../../app/utils/shell-quoting';
import {resolveOpenPath} from '../../lib/actions/open-path';

test('directory and regular-file facts constrain the platform executable policy', () => {
  const file = {directory: false, regular: true, executeBit: false};
  expect(openFileKind(file, 'win32')).toBe('regular-file');
  expect(openFileKind({...file, executeBit: true}, 'win32')).toBe('regular-file');
  expect(openFileKind(file, 'linux')).toBe('regular-file');
  expect(openFileKind({...file, executeBit: true}, 'linux')).toBe('executable-file');
  expect(openFileKind({...file, regular: false, executeBit: true}, 'linux')).toBe('regular-file');
  expect(openFileKind({...file, regular: false}, 'win32')).toBe('regular-file');
  expect(openFileKind({...file, directory: true}, 'win32')).toBe('directory');
});

test('quoting never submits an executable', () => {
  for (const shell of ['pwsh', 'bash', 'cmd.exe']) {
    const literal = quoteExecutable('two words', shell);
    expect(literal.kind).toBe('literal');
    if (literal.kind === 'literal') expect(literal.text).not.toMatch(/[\r\n]/);
    expect(quoteExecutable('bad\nname', shell).kind).toBe('refused');
  }
});

test('only a permitted inspection reaches consumption and the fresh result wins', async () => {
  const calls: string[] = [];
  const consume = async (path: string) => {
    calls.push(path);
    return {kind: 'described', directory: true, executable: false} as const;
  };
  expect(await resolveOpenPath('first', async () => ({kind: 'not-permitted'}), consume)).toEqual({
    kind: 'not-permitted'
  });
  expect(await resolveOpenPath('second', async () => ({kind: 'missing'}), consume)).toEqual({
    ok: true,
    kind: 'directory',
    cwd: 'second'
  });
  expect(calls).toEqual(['second']);
});
