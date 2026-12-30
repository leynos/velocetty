/** @file Exercise CLI installation without writing system links or prompting for sudo. */
import {beforeAll, expect, mock, test} from 'bun:test';
import {mkdtemp, readlink, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {registerModuleMock} from '../testUtils/mock-module';

const electron = () => ({clipboard: {}, dialog: {}});
const cliScriptPath = '/opt/Hyper/resources/bin/hyper';
const cliLinkPath = '/usr/local/bin/hyper';
let installCLI: typeof import('../../app/utils/cli-install').installCLI;

beforeAll(async () => {
  const appRequire = createRequire(new URL('../../app/utils/cli-install.ts', import.meta.url));
  registerModuleMock('electron', electron);
  registerModuleMock(appRequire.resolve('electron'), electron);
  registerModuleMock('../../app/config/paths', () => ({cliScriptPath, cliLinkPath}));
  registerModuleMock('../../app/notify', () => ({default: mock()}));
  ({installCLI} = await import('../../app/utils/cli-install'));
});

function installer(target: string | Error) {
  return {
    platform: 'linux' as const,
    isAppImage: false,
    readLink: mock(async (_name: string) => {
      if (target instanceof Error) throw target;
      return target;
    }),
    addSymlink: mock(async (_silent: boolean) => {}),
    report: mock()
  };
}

const lookupError = (code: string) => Object.assign(new Error('link lookup'), {code});

test('the package link wins even if the local directory is writable', async () => {
  const ports = installer(cliScriptPath);
  await installCLI(false, ports);
  expect(ports.readLink.mock.calls).toEqual([['/usr/bin/hyper']]);
  expect(ports.addSymlink).not.toHaveBeenCalled();
  expect(ports.report.mock.calls).toEqual([
    [false, {title: 'Hyper CLI installed', body: 'The system package provides /usr/bin/hyper.'}]
  ]);
});

for (const target of [lookupError('ENOENT'), lookupError('EINVAL'), '/other/bin/hyper']) {
  test(`creates a local symlink for ${target instanceof Error ? target.code : target}`, async () => {
    const ports = installer(target);
    await installCLI(false, ports);
    expect(ports.readLink.mock.calls).toEqual([['/usr/bin/hyper']]);
    expect(ports.addSymlink.mock.calls).toEqual([[true]]);
    expect(ports.report.mock.calls).toEqual([
      [false, {title: 'Hyper CLI installed', body: 'Symlink created at /usr/local/bin/hyper'}]
    ]);
  });
}

test('a denied lookup reports failure without creating a competing link', async () => {
  const ports = installer(lookupError('EACCES'));
  await installCLI(true, ports);
  expect(ports.addSymlink).not.toHaveBeenCalled();
  expect(ports.report.mock.calls).toEqual([
    [true, {title: 'Hyper CLI installation failed', body: 'Error: link lookup'}]
  ]);
});

test('AppImage installations skip both link operations', async () => {
  const ports = installer(cliScriptPath);
  await installCLI(false, {...ports, isAppImage: true});
  expect(ports.readLink).not.toHaveBeenCalled();
  expect(ports.addSymlink).not.toHaveBeenCalled();
  expect(ports.report.mock.calls).toEqual([]);
});

test('a local symlink failure reaches the notification sink', async () => {
  const ports = installer(lookupError('ENOENT'));
  ports.addSymlink.mockRejectedValue(new Error('cannot create link'));
  await installCLI(true, ports);
  expect(ports.addSymlink.mock.calls).toEqual([[false]]);
  expect(ports.report.mock.calls).toEqual([
    [true, {title: 'Hyper CLI installation failed', body: 'Error: cannot create link'}]
  ]);
});

test('macOS skips the Linux package lookup', async () => {
  const ports = installer(cliScriptPath);
  await installCLI(false, {...ports, platform: 'darwin'});
  expect(ports.readLink).not.toHaveBeenCalled();
  expect(ports.addSymlink.mock.calls).toEqual([[true]]);
});

test.skipIf(process.platform !== 'linux')('a real package symlink suppresses the local installer', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hyper-package-'));
  const link = path.join(directory, 'hyper');
  const ports = installer(cliScriptPath);
  try {
    await symlink(cliScriptPath, link);
    await installCLI(false, {...ports, readLink: () => readlink(link)});
    expect(ports.addSymlink).not.toHaveBeenCalled();
    expect(await readlink(link)).toBe(cliScriptPath);
    expect(ports.report.mock.calls).toEqual([
      [false, {title: 'Hyper CLI installed', body: 'The system package provides /usr/bin/hyper.'}]
    ]);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('unsupported platforms report a failure without reading or writing links', async () => {
  const ports = installer(cliScriptPath);
  await installCLI(true, {...ports, platform: 'aix'});
  expect(ports.readLink).not.toHaveBeenCalled();
  expect(ports.addSymlink).not.toHaveBeenCalled();
  expect(ports.report.mock.calls).toEqual([
    [true, {title: 'Hyper CLI installation failed', body: 'Unsupported platform aix'}]
  ]);
});
