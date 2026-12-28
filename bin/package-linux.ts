/**
 * @file Package a staged Linux build with nFPM. Run bun bin/package-linux.ts after make build-fast.
 * Supply the verified launcher and binary headers to the planner, then execute its jobs in order.
 */
import {constants} from 'node:fs';
import {access, chmod, cp, lstat, mkdtemp, rm, unlink} from 'node:fs/promises';
import path from 'node:path';

import {version} from '../app/package.json';
import {electronEntry, type LauncherFiles} from './package-linux/launcher';
import {verifyNfpmVersion, type ProcessResult} from './package-linux/nfpm';
import {linuxTarget, planPackages} from './package-linux/plan';

export {packageArchitecture} from './package-linux/plan';

export type PackagePorts = LauncherFiles &
  Readonly<{
    validateSandboxHelper: typeof validateSandboxHelper;
    createPackageStage: typeof createPackageStage;
    header: (file: string) => Promise<Uint8Array>;
    write: (file: string, contents: string) => Promise<void>;
    spawn: (command: string[], env?: Record<string, string>) => ProcessResult;
  }>;

async function createPackageStage(target: ReturnType<typeof linuxTarget>) {
  const packageStage = await mkdtemp(path.join('dist', `nfpm-${target.label}-`));
  const cleanup = () => rm(packageStage, {recursive: true, force: true});
  try {
    await cp(target.stage, packageStage, {recursive: true});
    // nFPM copies this directory mode to /opt/Hyper. The private temporary
    // directory starts at 0700, which would exclude every desktop user.
    await chmod(packageStage, 0o755);
    await unlink(path.join(packageStage, 'chrome-sandbox'));
    return {packageStage, cleanup};
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function isMissingSandboxHelper(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function validateSandboxHelper(target: ReturnType<typeof linuxTarget>) {
  const file = path.join(target.stage, 'chrome-sandbox');
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(file);
  } catch (error) {
    if (isMissingSandboxHelper(error)) {
      throw new Error('Missing staged Chromium sandbox helper', {cause: error});
    }
    throw error;
  }
  if (!info.isFile()) throw new Error('Expected a regular staged Chromium sandbox helper');
  return file;
}

const bunPorts: PackagePorts = {
  validateSandboxHelper,
  createPackageStage,
  exists: (file) => Bun.file(file).exists(),
  text: (file) => Bun.file(file).text(),
  access: (file, permission) => access(file, permission === 'execute' ? constants.X_OK : constants.R_OK),
  header: async (file) => new Uint8Array(await Bun.file(file).slice(0, 20).arrayBuffer()),
  write: async (file, contents) => {
    await Bun.write(file, contents);
  },
  spawn: (command, env) => {
    if (env) {
      const {success} = Bun.spawnSync(command, {env: {...process.env, ...env}, stdout: 'inherit', stderr: 'inherit'});
      return {success, stdout: ''};
    }
    const {success, stdout} = Bun.spawnSync(command);
    return {success, stdout: stdout.toString()};
  }
};

/** Example: packageLinux('arm64') builds both formats from linux-arm64-unpacked. */
export async function packageLinux(
  label: string = process.arch,
  ports: PackagePorts = bunPorts,
  options: {weeklyTag?: string | undefined} = {}
) {
  const target = linuxTarget(label);
  const entry = await electronEntry(target.stage, ports);
  const sandboxHelper = await ports.validateSandboxHelper(target);
  const [electron, chromeSandbox, bun, template] = await Promise.all([
    ports.header(entry),
    ports.header(sandboxHelper),
    ports.header(path.join(target.stage, 'resources/bin/bun')),
    ports.text('build/linux/nfpm.yaml')
  ]);
  const nfpm = path.resolve('target/bin/nfpm');
  if (!(await ports.exists(nfpm))) throw new Error('Missing nFPM. Run sh bin/install-nfpm.sh.');
  verifyNfpmVersion(ports.spawn([nfpm, '--version']));
  const {packageStage, cleanup} = await ports.createPackageStage(target);
  try {
    const plan = planPackages({
      target,
      packageStage,
      sandboxHelper,
      electron,
      chromeSandbox,
      bun,
      template,
      version,
      weeklyTag: options.weeklyTag
    });
    await ports.write(plan.config, plan.manifest);
    for (const {format, version: packageVersion, output} of plan.jobs) {
      const env = {...plan.env, PACKAGE_VERSION: packageVersion};
      const result = ports.spawn([nfpm, 'package', '-f', plan.config, '-p', format, '-t', output], env);
      if (!result.success) throw new Error(`nFPM failed to create ${output}`);
    }
  } finally {
    await cleanup();
  }
}

if (import.meta.main) await packageLinux(process.argv[2], bunPorts, {weeklyTag: process.argv[3]});
