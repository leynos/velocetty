/** @file Check the Preferences fallback independently of the host OS. */
import {expect, test} from 'bun:test';
import {ChildProcess} from 'node:child_process';
import {launchEditor} from '../../app/config/windows-editor';

for (const event of ['spawn', 'error']) {
  test(`editor reports ${event} and passes one literal filename`, async () => {
    const child = new ChildProcess();
    const file = String.raw`D:\My Files\A & B.json5`;
    const calls: unknown[] = [];
    const pending = launchEditor(
      file,
      () => 'D:/Windows',
      (editor, args) => {
        calls.push([editor, args]);
        return child;
      }
    );
    child.emit(event);
    expect(await pending).toBe(event === 'spawn');
    expect(calls).toEqual([[String.raw`D:\Windows\System32\notepad.exe`, [file]]]);
  });
}

test('missing or relative machine roots never launch an editor', async () => {
  let called = false;
  for (const root of [null, 'Windows', 'C:Windows', '/Windows']) {
    expect(
      await launchEditor(
        'config',
        () => root,
        () => {
          called = true;
          throw new Error('Unexpected launch');
        }
      )
    ).toBe(false);
  }
  expect(called).toBe(false);
});
