/** @file Check the Windows editor fallback through injected process and diagnostic ports. */
import path from 'node:path';
import {ChildProcess} from 'node:child_process';
import fc from 'fast-check';
import {expect, spyOn, test} from 'bun:test';
import {launchEditor, type LaunchEditorDiagnostic} from '../../app/config/windows-editor';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const file = String.raw`D:\My Files\A & B.json5`;
const validRoot = 'D:/Windows';

const emitSpawn = () => {
  const child = new ChildProcess();
  queueMicrotask(() => child.emit('spawn'));
  return child;
};

const diagnosticSink = () => {
  const diagnostics: LaunchEditorDiagnostic[] = [];
  return {diagnostics, report: (diagnostic: LaunchEditorDiagnostic) => diagnostics.push(diagnostic)};
};

test('editor reports spawn and passes one literal filename', async () => {
  const child = new ChildProcess();
  const calls: Array<[string, string[]]> = [];
  const pending = launchEditor(
    file,
    () => validRoot,
    (editor, args) => {
      calls.push([editor, args]);
      return child;
    }
  );
  child.emit('spawn');

  expect(await pending).toBe(true);
  expect(calls).toEqual([[path.win32.join(validRoot, 'System32', 'notepad.exe'), [file]]]);
});

test('editor reports child errors without logging the config path or error payload', async () => {
  const child = new ChildProcess();
  const sink = diagnosticSink();
  const pending = launchEditor(
    file,
    () => validRoot,
    () => child,
    sink.report
  );
  const error = Object.assign(new Error(`cannot launch ${file}`), {code: 'EACCES'});
  child.emit('error', error);

  expect(await pending).toBe(false);
  expect(sink.diagnostics).toEqual([{operation: 'launch-editor', reason: 'child-error'}]);
  const diagnosticText = JSON.stringify(sink.diagnostics);
  expect(diagnosticText).not.toContain(file);
  expect(diagnosticText).not.toContain(error.message);
  expect(diagnosticText).not.toContain('EACCES');
});

test('missing and invalid machine roots report fixed categories without root values', async () => {
  const sink = diagnosticSink();
  let called = false;
  for (const root of [null, 'Windows', 'C:Windows', '/Windows']) {
    expect(
      await launchEditor(
        file,
        () => root,
        () => {
          called = true;
          throw new Error('Unexpected launch');
        },
        sink.report
      )
    ).toBe(false);
  }

  expect(called).toBe(false);
  expect(sink.diagnostics).toEqual([
    {operation: 'launch-editor', reason: 'missing-system-root'},
    {operation: 'launch-editor', reason: 'invalid-system-root'},
    {operation: 'launch-editor', reason: 'invalid-system-root'},
    {operation: 'launch-editor', reason: 'invalid-system-root'}
  ]);
  expect(JSON.stringify(sink.diagnostics)).not.toContain('Windows');
});

test('root reader and synchronous launch exceptions return false with fixed diagnostics', async () => {
  const sink = diagnosticSink();
  const failedRead = await launchEditor(
    file,
    () => {
      throw new Error(`registry value for ${file}`);
    },
    undefined,
    sink.report
  );
  const failedLaunch = await launchEditor(
    file,
    () => validRoot,
    () => {
      throw new Error(`launch failed for ${file}`);
    },
    sink.report
  );

  expect(failedRead).toBe(false);
  expect(failedLaunch).toBe(false);
  expect(sink.diagnostics).toEqual([
    {operation: 'launch-editor', reason: 'unexpected-error'},
    {operation: 'launch-editor', reason: 'unexpected-error'}
  ]);
  const diagnosticText = JSON.stringify(sink.diagnostics);
  expect(diagnosticText).not.toContain(file);
  expect(diagnosticText).not.toContain('registry value');
  expect(diagnosticText).not.toContain('launch failed');
});

test('default warnings contain only fixed launch operation and failure labels', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await launchEditor(file, () => null);
    await launchEditor(file, () => 'private-registry-value');

    const child = new ChildProcess();
    const childFailure = launchEditor(
      file,
      () => validRoot,
      () => child
    );
    child.emit('error', new Error(`cannot launch ${file}`));
    await childFailure;

    await launchEditor(file, () => {
      throw new Error(`registry failure for ${file}`);
    });

    expect(warning.mock.calls).toEqual([
      ['launch-editor: missing-system-root'],
      ['launch-editor: invalid-system-root'],
      ['launch-editor: child-error'],
      ['launch-editor: unexpected-error']
    ]);
    const logged = JSON.stringify(warning.mock.calls);
    expect(logged).not.toContain(file);
    expect(logged).not.toContain('private-registry-value');
    expect(logged).not.toContain('registry failure');
    expect(logged).not.toContain('cannot launch');
  } finally {
    warning.mockRestore();
  }
});

const assertLiteralFileArgument = async (generatedFile: string) => {
  const calls: Array<[string, string[]]> = [];
  const result = await launchEditor(
    generatedFile,
    () => validRoot,
    (editor, args) => {
      calls.push([editor, args]);
      return emitSpawn();
    },
    () => {}
  );

  expect(result).toBe(true);
  expect(calls).toEqual([[path.win32.join(validRoot, 'System32', 'notepad.exe'), [generatedFile]]]);
};

test('every non-empty filename reaches the editor as one literal argument', async () => {
  await fc.assert(fc.asyncProperty(fc.string({minLength: 1}), assertLiteralFileArgument), {
    numRuns: fastCheckRunCount()
  });
});

const assertOnlyAbsoluteDriveRootsLaunch = async (root: string) => {
  const sink = diagnosticSink();
  let calls = 0;
  const valid = /^[a-z]:[\\/]/i.test(root);
  const result = await launchEditor(
    file,
    () => root,
    () => {
      calls++;
      return emitSpawn();
    },
    sink.report
  );

  expect(calls).toBe(valid ? 1 : 0);
  expect(result).toBe(valid);
  expect(sink.diagnostics.length).toBe(valid ? 0 : 1);
};

test('only drive-absolute SystemRoot values can launch an editor', async () => {
  await fc.assert(fc.asyncProperty(fc.string(), assertOnlyAbsoluteDriveRootsLaunch), {
    numRuns: fastCheckRunCount()
  });
});

test('the default process adapter reports a missing executable', async () => {
  const {diagnostics, report} = diagnosticSink();
  const root = path.win32.join('C:/', crypto.randomUUID());
  expect(await launchEditor(file, () => root, undefined, report)).toBe(false);
  expect(diagnostics).toEqual([{operation: 'launch-editor', reason: 'child-error'}]);
});

test('registry read failures do not attempt to launch an editor', async () => {
  const {diagnostics, report} = diagnosticSink();
  let launched = false;
  const result = await launchEditor(
    file,
    () => ({kind: 'read-error'}),
    () => {
      launched = true;
      return emitSpawn();
    },
    report
  );
  expect(result).toBe(false);
  expect(launched).toBe(false);
  expect(diagnostics).toEqual([{operation: 'launch-editor', reason: 'registry-read-error'}]);
});
