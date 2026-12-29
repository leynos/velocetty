/** @file Exercise Windows config-editor wiring in an isolated Bun subprocess. */
import {spawnSync} from 'node:child_process';
import {ChildProcess} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {expect, mock, test} from 'bun:test';
import {registerModuleMock} from '../testUtils/mock-module';

const childMode = process.env.VELOCETTY_OPEN_CONFIG_EDITOR_CHILD === '1';

if (childMode) {
  const configPath = String.raw`C:\Users\fixture\AppData\Roaming\Velocetty\config.json5`;
  type RegistryState = {defaultProgram: string; systemRoot: string | null; shellError: string};
  const registryState: RegistryState = {
    defaultProgram: '',
    systemRoot: String.raw`C:\Windows`,
    shellError: ''
  };
  const execFileCalls: Array<{editor: string; args: string[]}> = [];
  const shellOpenPath = mock(async () => registryState.shellError);
  const execFile = mock((editor: string, args: string[]) => {
    execFileCalls.push({editor, args});
    const child = new ChildProcess();
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const fileExtsKey = {name: 'file-exts'};
  const userChoiceKey = {name: 'user-choice'};
  const registry = {
    HKCU: 'HKCU',
    HKLM: 'HKLM',
    Access: {READ: 'read'},
    openKey: mock((_root: string, key: string) => {
      if (key.endsWith(String.raw`FileExts\.json5`)) return fileExtsKey;
      return registryState.defaultProgram ? userChoiceKey : null;
    }),
    enumKeyNames: mock(() => (registryState.defaultProgram ? ['UserChoice'] : [])),
    queryValue: mock(() => registryState.defaultProgram),
    closeKey: mock(() => {}),
    getValue: mock(() => registryState.systemRoot)
  };
  const appRequire = createRequire(new URL('../../app/config/open.ts', import.meta.url));

  Object.defineProperty(process, 'platform', {configurable: true, value: 'win32'});
  const electronModule = () => ({shell: {openPath: shellOpenPath}});
  registerModuleMock('electron', electronModule);
  registerModuleMock(appRequire.resolve('electron'), electronModule);
  registerModuleMock('native-reg', () => registry);
  registerModuleMock(appRequire.resolve('native-reg'), () => registry);
  registerModuleMock('node:child_process', () => ({execFile}));
  registerModuleMock(fileURLToPath(new URL('../../app/config/paths.ts', import.meta.url)), () => ({
    cfgPath: configPath
  }));

  const {default: openConfig} = await import('../../app/config/open');

  test('no default association launches System32 Notepad with one config argument', async () => {
    registryState.defaultProgram = '';
    registryState.systemRoot = String.raw`C:\Windows`;
    execFileCalls.length = 0;

    expect(await openConfig()).toBe(true);
    expect(execFileCalls).toEqual([
      {
        editor: String.raw`C:\Windows\System32\notepad.exe`,
        args: [configPath]
      }
    ]);
    expect(shellOpenPath).not.toHaveBeenCalled();
    expect(registry.getValue).toHaveBeenCalledWith(
      'HKLM',
      String.raw`SOFTWARE\Microsoft\Windows NT\CurrentVersion`,
      'SystemRoot'
    );
  });

  test('missing and non-drive SystemRoot values return false without launching', async () => {
    registryState.defaultProgram = '';
    for (const root of [null, 'Windows']) {
      registryState.systemRoot = root;
      execFileCalls.length = 0;

      expect(await openConfig()).toBe(false);
      expect(execFileCalls).toEqual([]);
    }
    expect(shellOpenPath).not.toHaveBeenCalled();
  });

  test('a default association uses shell.openPath and maps an empty error to true', async () => {
    registryState.defaultProgram = 'json5-file-handler';
    registryState.systemRoot = String.raw`C:\Windows`;
    registryState.shellError = '';
    execFileCalls.length = 0;

    expect(await openConfig()).toBe(true);
    expect(shellOpenPath).toHaveBeenCalledWith(configPath);
    expect(execFileCalls).toEqual([]);

    registryState.shellError = 'association unavailable';
    expect(await openConfig()).toBe(false);
    expect(shellOpenPath).toHaveBeenCalledTimes(2);
  });
} else {
  test('Windows config-editor wiring passes in an isolated platform and module environment', () => {
    const child = spawnSync(process.execPath, ['test', '--isolate', fileURLToPath(import.meta.url)], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {...process.env, VELOCETTY_OPEN_CONFIG_EDITOR_CHILD: '1'},
      timeout: 15_000
    });

    if (child.error) throw child.error;
    const output = `${child.stdout}\n${child.stderr}`;
    expect(child.status, output).toBe(0);
    expect(output).toContain('3 pass');
    expect(output).toContain('0 fail');
  });
}
