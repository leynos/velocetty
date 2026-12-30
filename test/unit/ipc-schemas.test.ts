/** @file Verifies IPC command exclusions and clipboard and settings response schemas. */
import {describe, expect, test} from 'bun:test';
import {ZodError} from 'zod';

import {ipcResponseSchemas} from '../../lib/transport/ipc-schemas';

test('renderer commands exclude arbitrary process execution', () => {
  const keys = Object.keys(ipcResponseSchemas);
  expect(keys).not.toContain('child_process.exec');
  expect(keys).not.toContain('child_process.execFile');
});

describe('clipboard command schemas', () => {
  test('accepts a list of file paths', () => {
    expect(ipcResponseSchemas['clipboard.readFilePaths'].parse(['/tmp/a.txt'])).toEqual(['/tmp/a.txt']);
  });

  test('rejects non-string file paths', () => {
    expect(() => ipcResponseSchemas['clipboard.readFilePaths'].parse([42])).toThrow(ZodError);
  });

  test('accepts clipboard text', () => {
    expect(ipcResponseSchemas['clipboard.readText'].parse('hello')).toBe('hello');
  });

  test('accepts a void payload for write commands', () => {
    // A write command resolves with no value; the schema must accept that
    // absence rather than reject the handler's result.
    expect(ipcResponseSchemas['clipboard.writeText'].safeParse(void 0).success).toBe(true);
  });
});

describe('settings command schemas', () => {
  const snapshot = {
    revision: 3,
    filePath: '/home/user/.config/Hyper/config.json5',
    fileStatus: {kind: 'ok' as const},
    userValues: {fontSize: 16},
    defaultValues: {fontSize: 12},
    profileOverriddenKeys: ['fontSize']
  };

  test('accepts a settings snapshot', () => {
    expect(ipcResponseSchemas['settings:getSnapshot'].parse(snapshot)).toEqual(snapshot);
  });

  test('accepts every file status shape', () => {
    const statuses = [
      {kind: 'ok'},
      {kind: 'missing'},
      {kind: 'legacy-json'},
      {kind: 'unparseable', diagnostics: [{path: '/', message: 'bad', suggestedFix: 'fix it'}]},
      {kind: 'unreadable', diagnostics: [{path: '/', message: 'bad', suggestedFix: 'fix it'}]},
      {kind: 'invalid', diagnostics: [{path: '/config/fontSize', message: 'bad', suggestedFix: 'fix it'}]}
    ];
    for (const fileStatus of statuses) {
      expect(ipcResponseSchemas['settings:getSnapshot'].safeParse({...snapshot, fileStatus}).success).toBe(true);
    }
  });

  test('rejects an unknown file status', () => {
    expect(
      ipcResponseSchemas['settings:getSnapshot'].safeParse({...snapshot, fileStatus: {kind: 'unexpected'}}).success
    ).toBe(false);
  });

  test('accepts applied, rejected, and failed write outcomes', () => {
    const outcomes = [
      {kind: 'applied', snapshot},
      {kind: 'rejected', diagnostics: [{path: '/config/fontSize', message: 'bad', suggestedFix: 'fix it'}]},
      {kind: 'failed', reason: 'user-config-invalid'},
      {kind: 'failed', reason: 'io-error', detail: 'EPERM'}
    ];
    for (const outcome of outcomes) {
      expect(ipcResponseSchemas['settings:setValue'].safeParse(outcome).success).toBe(true);
      expect(ipcResponseSchemas['settings:resetValue'].safeParse(outcome).success).toBe(true);
    }
  });

  test('rejects a malformed write outcome', () => {
    expect(ipcResponseSchemas['settings:setValue'].safeParse({kind: 'applied'}).success).toBe(false);
  });
});

test('a loaded plug-in can lack a manifest version without hiding its peers', () => {
  const versions = ipcResponseSchemas.getLoadedPluginVersions;
  const entries = [{name: 'local'}, {name: 'installed', version: '1.0.0'}];
  expect(versions.parse(entries)).toEqual(entries);
  expect(versions.safeParse([{name: 'bad', version: 42}]).success).toBe(false);
});
