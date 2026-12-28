/**
 * @file Exercise staging and nFPM decisions with synthetic headers and in-memory ports.
 * The driver suite separately runs the Bun CLI against temporary Linux staging trees.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';

import {packageLinux, type PackagePorts} from '../../bin/package-linux';
import {weeklyRpmVersion} from '../../bin/package-linux/weekly-version';
import {linuxTarget, planPackages} from '../../bin/package-linux/plan';
import {verifyNfpmVersion} from '../../bin/package-linux/nfpm';

const template = `arch: \${PACKAGE_ARCH}\nversion: \${PACKAGE_VERSION}\ncontents:\n  - src: \${PACKAGE_STAGE}/\n    dst: /opt/Hyper\n    type: tree\n  - src: \${PACKAGE_SANDBOX_HELPER}\n    dst: /opt/Hyper/chrome-sandbox\n    expand: true\n    file_info:\n      owner: root\n      group: root\n      mode: 04755`;

function header(machine: number) {
  const bytes = new Uint8Array(20);
  bytes.set([127, 69, 76, 70, 2, 1]);
  bytes[18] = machine;
  return bytes;
}

for (const [label, stage, arch, machine] of [
  ['x64', 'dist/linux-unpacked', 'amd64', 62],
  ['arm64', 'dist/linux-arm64-unpacked', 'arm64', 183]
] as const) {
  test(`plans ${label} manifests and both output formats without host state`, () => {
    const target = linuxTarget(label);
    const bytes = header(machine);
    const packageStage = `dist/nfpm-${label}-test`;
    const sandboxHelper = `${stage}/chrome-sandbox`;
    const plan = planPackages({
      target,
      packageStage,
      sandboxHelper,
      electron: bytes,
      chromeSandbox: bytes,
      bun: bytes,
      template,
      version: '1.2.3'
    });
    expect(plan.manifest).toBe(
      `arch: \${PACKAGE_ARCH}\nversion: \${PACKAGE_VERSION}\ncontents:\n  - src: ${packageStage}/\n    dst: /opt/Hyper\n    type: tree\n  - src: \${PACKAGE_SANDBOX_HELPER}\n    dst: /opt/Hyper/chrome-sandbox\n    expand: true\n    file_info:\n      owner: root\n      group: root\n      mode: 04755`
    );
    expect(plan.env).toEqual({
      PACKAGE_ARCH: arch,
      PACKAGE_STAGE: packageStage,
      PACKAGE_SANDBOX_HELPER: sandboxHelper,
      PACKAGE_VERSION: '1.2.3'
    });
    expect(plan.config).toBe(`dist/nfpm-${label}.yaml`);
    expect(plan.jobs).toEqual(
      (['deb', 'rpm'] as const).map((format) => ({
        format,
        version: '1.2.3',
        output: `dist/Hyper-1.2.3-${label}.${format}`
      }))
    );
  });
}

test('derives strictly dated RPM versions that sort below the final stable release', () => {
  const first = weeklyRpmVersion('4.0.0-canary.5', 'weekly-2026-12-21');
  const second = weeklyRpmVersion('4.0.0-canary.5', 'weekly-2026-12-28');
  expect(first).toBe('4.0.0~weekly.20261221');
  expect(second).toBe('4.0.0~weekly.20261228');

  for (const tag of ['weekly-2026-02-30', 'weekly-2026-12-28-extra', 'weekly-0000-01-03']) {
    expect(() => weeklyRpmVersion('4.0.0-canary.5', tag)).toThrow();
  }
  expect(() => weeklyRpmVersion('4.0.0-canary.5', 'weekly-2026-12-22')).toThrow('Expected a Monday');
  expect(() => weeklyRpmVersion('4.0.0', 'weekly-2026-12-21')).toThrow('prerelease base version');
  expect(() => weeklyRpmVersion('4.0.0-canary.01', 'weekly-2026-12-21')).toThrow('prerelease base version');
});

test('applies the weekly version to RPM only and preserves ordinary package versions', () => {
  const bytes = header(62);
  const plan = planPackages({
    target: linuxTarget('x64'),
    packageStage: 'dist/nfpm-x64-test',
    sandboxHelper: 'dist/linux-unpacked/chrome-sandbox',
    electron: bytes,
    chromeSandbox: bytes,
    bun: bytes,
    template,
    version: '4.0.0-canary.5',
    weeklyTag: 'weekly-2026-12-21'
  });
  expect(plan.jobs).toEqual([
    {format: 'deb', version: '4.0.0-canary.5', output: 'dist/Hyper-4.0.0-canary.5-x64.deb'},
    {format: 'rpm', version: '4.0.0~weekly.20261221', output: 'dist/Hyper-4.0.0~weekly.20261221-x64.rpm'}
  ]);
  expect(plan.env.PACKAGE_VERSION).toBe('4.0.0-canary.5');
});

test('rejects an unsupported target, mixed staged runtimes and a mismatched tree', () => {
  expect(() => linuxTarget('ia32')).toThrow('Expected Linux x64 or arm64');
  const input = {
    target: linuxTarget('x64'),
    packageStage: 'dist/nfpm-x64-test',
    sandboxHelper: 'dist/linux-unpacked/chrome-sandbox',
    electron: header(183),
    chromeSandbox: header(62),
    bun: header(62),
    template,
    version: '1'
  };
  expect(() => planPackages({...input, bun: header(62)})).toThrow('architectures differ');
  expect(() => planPackages({...input, bun: header(183)})).toThrow('does not match');
  expect(() => planPackages({...input, electron: header(62), chromeSandbox: header(183)})).toThrow(
    'Chromium sandbox helper does not match'
  );
});

test('requires a successful nFPM probe and an exact release version line', () => {
  const stdout = 'application: nfpm\nGitVersion: 2.49.0\n';
  expect(() => verifyNfpmVersion({success: true, stdout})).not.toThrow();
  expect(() => verifyNfpmVersion({success: false, stdout})).toThrow('Expected nFPM');
  for (const version of ['2.48.0', '2.49.0-rc1', '2.49.01', '2x49x0']) {
    expect(() => verifyNfpmVersion({success: true, stdout: `GitVersion: ${version}`})).toThrow('Expected nFPM');
  }
});

function fixture(success: boolean) {
  const commands: string[][] = [];
  const manifests: string[] = [];
  const stages: string[] = [];
  const ports: PackagePorts = {
    validateSandboxHelper: async ({stage}) => path.join(stage, 'chrome-sandbox'),
    createPackageStage: async () => {
      stages.push('create');
      return {
        packageStage: 'fixture-stage',
        cleanup: async () => {
          stages.push('cleanup');
        }
      };
    },
    exists: async (file) => file === path.resolve('target/bin/nfpm'),
    text: async () => template,
    header: async () => header(62),
    access: async () => {
      throw new Error('Unexpected wrapper check');
    },
    write: async (file) => {
      manifests.push(file);
    },
    spawn: (command) => {
      commands.push(command);
      return {success, stdout: 'GitVersion: 2.49.0'};
    }
  };
  return {ports, commands, manifests, stages};
}

test('the only subprocesses are the local nFPM probe and the two package builds', async () => {
  const {ports, commands, manifests, stages} = fixture(true);
  await packageLinux('x64', ports);
  const binary = path.resolve('target/bin/nfpm');
  expect(commands.map(([file, operation]) => [file, operation])).toEqual([
    [binary, '--version'],
    [binary, 'package'],
    [binary, 'package']
  ]);
  expect(manifests).toEqual(['dist/nfpm-x64.yaml']);
  expect(stages).toEqual(['create', 'cleanup']);
});

test('a failed version probe prevents manifest writes and packaging', async () => {
  const {ports, commands, manifests, stages} = fixture(false);
  await expect(packageLinux('x64', ports)).rejects.toThrow('Expected nFPM');
  expect(commands).toEqual([[path.resolve('target/bin/nfpm'), '--version']]);
  expect(manifests).toEqual([]);
  expect(stages).toEqual([]);
});

test('a failed manifest write removes the private stage before returning', async () => {
  const {ports, commands, stages, manifests} = fixture(true);
  const write = async (file: string) => {
    manifests.push(file);
    throw new Error('No space for manifest');
  };
  await expect(packageLinux('x64', {...ports, write})).rejects.toThrow('No space for manifest');
  expect(manifests).toEqual(['dist/nfpm-x64.yaml']);
  expect(commands).toEqual([[path.resolve('target/bin/nfpm'), '--version']]);
  expect(stages).toEqual(['create', 'cleanup']);
});
