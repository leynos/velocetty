/** @file Proves uncertain publisher probes preserve keybindings temporary files. */
import {afterEach, expect, test} from 'bun:test';

import * as fs from 'node:fs';
import path from 'node:path';

import {createFileKeybindingsStore} from '../../app/config/keybindings-store';
import {processIsRunning} from '../../app/config/keybindings-temporary-owner';
import {
  cleanupWorkspaces,
  createWorkspace,
  errorWithCode,
  TEMPORARY_PREFIX,
  targetPathIn
} from '../testUtils/keybindings-store-harness';

afterEach(cleanupWorkspaces);

const PUBLISHER_PID = 4242;

const failingPidProbe =
  (code: string) =>
  (processId: number): void => {
    expect(processId).toBe(PUBLISHER_PID);
    throw errorWithCode(code);
  };

const temporaryPathFor = (workspace: string) => path.join(workspace, `${TEMPORARY_PREFIX}${PUBLISHER_PID}.0.tmp`);

for (const {code, isRunning} of [
  {code: 'EPERM', isRunning: true},
  {code: 'EACCES', isRunning: true},
  {code: 'ESRCH', isRunning: false}
]) {
  test(`stale cleanup ${isRunning ? 'keeps' : 'removes'} a publisher after ${code}`, () => {
    const workspace = createWorkspace();
    const temporaryPath = temporaryPathFor(workspace);
    fs.writeFileSync(temporaryPath, 'in flight', 'utf8');
    const store = createFileKeybindingsStore({
      filePath: targetPathIn(workspace),
      isProcessRunning: () => processIsRunning(PUBLISHER_PID, failingPidProbe(code))
    });

    store.removeStaleTemporaryFiles();

    expect(fs.existsSync(temporaryPath)).toBe(isRunning);
  });
}

test('stale cleanup preserves a file when the injected owner check throws', () => {
  const workspace = createWorkspace();
  const temporaryPath = temporaryPathFor(workspace);
  fs.writeFileSync(temporaryPath, 'in flight', 'utf8');
  const store = createFileKeybindingsStore({
    filePath: targetPathIn(workspace),
    isProcessRunning: () => {
      throw new Error('PID probe failed');
    }
  });

  store.removeStaleTemporaryFiles();

  expect(fs.readFileSync(temporaryPath, 'utf8')).toBe('in flight');
});
