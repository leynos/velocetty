/**
 * @file Exercise staging and nFPM decisions with synthetic headers and in-memory ports.
 * The driver suite separately runs the Bun CLI against temporary Linux staging trees.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';

import {packageLinux, type PackageOptions, type PackagePorts, type PackageStaging} from '../../bin/package-linux';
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
      ['deb', 'rpm'].map((format) => ({format, output: `dist/Hyper-1.2.3-${label}.${format}`}))
    );
  });
}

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
  const nfpmBinaryPath = '/fixture/tools/nfpm';
  const templatePath = '/fixture/templates/nfpm.yaml';
  const commands: string[][] = [];
  const manifests: string[] = [];
  const stages: string[] = [];
  const templateReads: string[] = [];
  const ports: PackagePorts = {
    exists: async (file) => file === nfpmBinaryPath,
    text: async (file) => {
      templateReads.push(file);
      return template;
    },
    header: async () => header(62),
    access: async () => {
      throw new Error('Unexpected wrapper check');
    },
    write: async (file) => {
      manifests.push(file);
    },
    build: ({command}) => {
      commands.push(command);
      return {kind: 'completed', result: success};
    },
    probe: (command) => {
      commands.push(command);
      return {kind: 'completed', result: {success, stdout: 'GitVersion: 2.49.0'}};
    }
  };
  const staging: PackageStaging = {
    validateSandboxHelper: async ({stage}) => path.join(stage, 'chrome-sandbox'),
    copyPackageStage: async () => {
      stages.push('copy');
      return {
        packageStage: 'fixture-stage',
        cleanup: async () => {
          stages.push('cleanup');
        }
      };
    },
    makePackageStageAccessible: async (stage) => {
      stages.push(`chmod:${stage}`);
    },
    removePackageStageSandboxHelper: async (stage) => {
      stages.push(`remove-helper:${stage}`);
    }
  };
  const options: PackageOptions = {
    ports,
    staging,
    paths: {nfpmBinaryPath, templatePath}
  };
  return {commands, manifests, options, ports, stages, templateReads, nfpmBinaryPath, templatePath};
}

test('the only subprocesses are the local nFPM probe and the two package builds', async () => {
  const {commands, manifests, options, stages, templateReads, nfpmBinaryPath, templatePath} = fixture(true);
  await packageLinux('x64', options);
  expect(commands.map(([file, operation]) => [file, operation])).toEqual([
    [nfpmBinaryPath, '--version'],
    [nfpmBinaryPath, 'package'],
    [nfpmBinaryPath, 'package']
  ]);
  expect(manifests).toEqual(['dist/nfpm-x64.yaml']);
  expect(templateReads).toEqual([templatePath]);
  expect(stages).toEqual(['copy', 'chmod:fixture-stage', 'remove-helper:fixture-stage', 'cleanup']);
});

test('a failed version probe prevents manifest writes and packaging', async () => {
  const {options, commands, manifests, stages, nfpmBinaryPath} = fixture(false);
  await expect(packageLinux('x64', options)).rejects.toThrow('Expected nFPM');
  expect(commands).toEqual([[nfpmBinaryPath, '--version']]);
  expect(manifests).toEqual([]);
  expect(stages).toEqual([]);
});

test('a failed manifest write removes the private stage before returning', async () => {
  const {options, ports, commands, stages, manifests, nfpmBinaryPath} = fixture(true);
  const write = async (file: string) => {
    manifests.push(file);
    throw new Error('No space for manifest');
  };
  await expect(packageLinux('x64', {...options, ports: {...ports, write}})).rejects.toThrow('No space for manifest');
  expect(manifests).toEqual(['dist/nfpm-x64.yaml']);
  expect(commands).toEqual([[nfpmBinaryPath, '--version']]);
  expect(stages).toEqual(['copy', 'chmod:fixture-stage', 'remove-helper:fixture-stage', 'cleanup']);
});

test('an unavailable builder preserves its cause and releases the private stage', async () => {
  const {options, ports, stages} = fixture(true);
  const cause = new Error('executable removed after probe');
  const build = () => ({kind: 'unavailable', cause}) as const;
  await expect(packageLinux('x64', {...options, ports: {...ports, build}})).rejects.toMatchObject({cause});
  expect(stages.at(-1)).toBe('cleanup');
});
