/** @file Check plugin installation error reporting through an injected process port. */
import {beforeAll, expect, mock, spyOn, test} from 'bun:test';
import type {InstallPorts} from '../../app/plugins/install';
import {registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';

const runtime = 'C:/Program Files/Velocetty/bin/bun.exe';
const pluginDirectory = 'C:/Users/Example/AppData/Roaming/Velocetty/plugins';
const cacheDirectory = `${pluginDirectory}/cache`;
let installer: typeof import('../../app/plugins/install');

beforeAll(async () => {
  registerElectronMock();
  resetElectronMock();
  installer = await importFresh<typeof import('../../app/plugins/install')>(
    '../../app/plugins/install',
    'plugins_install_unit'
  );
});

function ports(execFile: InstallPorts['execFile']): InstallPorts {
  return {runtime, pluginDirectory, cacheDirectory, execFile};
}

function installResult(dependencies: InstallPorts): Promise<string | null> {
  return new Promise((resolve) => installer.install(resolve, undefined, dependencies));
}

test('a launch failure with empty stderr reaches the caller as a non-empty error', async () => {
  const launchError = Object.assign(new Error(`spawn ${runtime} ENOENT`), {cmd: runtime, code: 'ENOENT'});
  let invocation: {file: string; args: string[]; cwd: string} | undefined;
  const result = await installResult(
    ports((file, args, options, callback) => {
      invocation = {file, args, cwd: String(options.cwd ?? '')};
      callback(launchError, '', '');
    })
  );

  expect(result).toBe(launchError.message);
  expect(result).not.toBe('');
  expect(invocation).toEqual({
    file: runtime,
    args: ['install', '--production', '--silent'],
    cwd: pluginDirectory
  });
});

test('successful installation still reports null to the caller', async () => {
  let invocation: {file: string; args: string[]; cwd: string; cache: string; encoding: string | undefined} | undefined;
  const result = await installResult(
    ports((file, args, options, callback) => {
      invocation = {
        file,
        args,
        cwd: String(options.cwd ?? ''),
        cache: options.env?.BUN_INSTALL_CACHE_DIR ?? '',
        encoding: options.encoding
      };
      callback(null, '', '');
    })
  );

  expect(result).toBeNull();
  expect(invocation).toEqual({
    file: runtime,
    args: ['install', '--production', '--silent'],
    cwd: pluginDirectory,
    cache: cacheDirectory,
    encoding: 'utf8'
  });
});

test('a missing runtime disables installation before process creation', async () => {
  const launch = mock(() => {});
  const log = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await installResult({...ports(launch), runtime: undefined});
    expect(result).toBe(
      'Plugin installation disabled. Set BUN_PATH to an absolute path to bun.exe or restore the bundled runtime.'
    );
    expect(launch).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([['Plugin installation disabled: no trusted Bun runtime.']]);
  } finally {
    log.mockRestore();
  }
});
