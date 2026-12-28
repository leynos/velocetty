/**
 * @file Package a staged Linux build with nFPM. Run bun bin/package-linux.ts after make build-fast.
 * Supply the verified launcher and binary headers to the planner, then execute its jobs in order.
 */
import {constants} from 'node:fs';
import {access, chmod, cp, lstat, mkdir, mkdtemp, rm, unlink} from 'node:fs/promises';
import path from 'node:path';

import {version} from '../app/package.json';
import {selectElectronEntry, verifyLinuxLauncher, type LauncherFiles} from './package-linux/launcher';
import {verifyNfpmVersion, type ProcessResult} from './package-linux/nfpm';
import {linuxTarget, planPackages} from './package-linux/plan';

export {packageArchitecture} from './package-linux/plan';

type LaunchResult<T> = {kind: 'completed'; result: T} | {kind: 'unavailable'; cause: unknown};

function launch<T>(run: () => T): LaunchResult<T> {
  try {
    return {kind: 'completed', result: run()};
  } catch (error) {
    return {kind: 'unavailable', cause: error};
  }
}

export type PackagePorts = LauncherFiles &
  Readonly<{
    header: (file: string) => Promise<Uint8Array>;
    write: (file: string, contents: string) => Promise<void>;
    probe: (command: string[]) => LaunchResult<ProcessResult>;
    build: (job: {command: string[]; env: Record<string, string>}) => LaunchResult<boolean>;
  }>;

type PackageStage = Readonly<{packageStage: string; iconStage: string; cleanup: () => Promise<void>}>;

/** Example: copyPackageStage(target) returns a copied stage and its cleanup action. */
async function copyPackageStage(target: ReturnType<typeof linuxTarget>): Promise<PackageStage> {
  const stagingRoot = await mkdtemp(path.join('dist', `nfpm-${target.label}-`));
  const packageStage = path.join(stagingRoot, 'app');
  const iconStage = path.join(stagingRoot, 'icons');
  const cleanup = () => rm(stagingRoot, {recursive: true, force: true});
  try {
    await mkdir(packageStage);
    await mkdir(iconStage);
    await cp(target.stage, packageStage, {recursive: true});
    return {packageStage, iconStage, cleanup};
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Example: makePackageStageAccessible(stage) sets the copied tree mode to 0755. */
async function makePackageStageAccessible(packageStage: string) {
  // nFPM copies this directory mode to /opt/Hyper. The private temporary
  // directory starts at 0700, which would exclude every desktop user.
  await chmod(packageStage, 0o755);
}

/** Example: removePackageStageSandboxHelper(stage) removes the separate sandbox helper. */
async function removePackageStageSandboxHelper(packageStage: string) {
  await unlink(path.join(packageStage, 'chrome-sandbox'));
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

export type PackageStaging = Readonly<{
  validateSandboxHelper: typeof validateSandboxHelper;
  copyPackageStage: typeof copyPackageStage;
  makePackageStageAccessible: typeof makePackageStageAccessible;
  removePackageStageSandboxHelper: typeof removePackageStageSandboxHelper;
}>;

export type PackagePaths = Readonly<{
  nfpmBinaryPath: string;
  templatePath: string;
  electronBinaryPath: string;
  iconSourcePath: string;
  iconRendererPath: string;
}>;

/** Paths, I/O ports and staging operations injected into packageLinux. */
export type PackageOptions = Readonly<{
  weeklyTag?: string | undefined;
  ports?: PackagePorts;
  staging?: PackageStaging;
  paths?: PackagePaths;
}>;

/** Example: defaultPaths() locates the repository nFPM binary and template. */
const defaultPaths = (): PackagePaths => ({
  nfpmBinaryPath: path.resolve('target/bin/nfpm'),
  templatePath: path.resolve('build/linux/nfpm.yaml'),
  electronBinaryPath: path.resolve('node_modules/electron/dist/electron'),
  iconSourcePath: path.resolve('build/icon.icns'),
  iconRendererPath: path.resolve('bin/package-linux/render-icons.mjs')
});

const bunStaging: PackageStaging = {
  validateSandboxHelper,
  copyPackageStage,
  makePackageStageAccessible,
  removePackageStageSandboxHelper
};

const bunPorts: PackagePorts = {
  exists: (file) => Bun.file(file).exists(),
  text: (file) => Bun.file(file).text(),
  access: (file, permission) => access(file, permission === 'execute' ? constants.X_OK : constants.R_OK),
  header: async (file) => new Uint8Array(await Bun.file(file).slice(0, 20).arrayBuffer()),
  write: async (file, contents) => {
    await Bun.write(file, contents);
  },
  probe: (command) =>
    launch(() => {
      const {success, stdout} = Bun.spawnSync(command);
      return {success, stdout: stdout.toString()};
    }),
  build: ({command, env}) =>
    launch(() => Bun.spawnSync(command, {env: {...process.env, ...env}, stdout: 'inherit', stderr: 'inherit'}).success)
};

/** Example: probeNfpm(ports, paths) rejects missing or unexpected nFPM versions. */
async function probeNfpm(ports: Pick<PackagePorts, 'exists' | 'probe'>, {nfpmBinaryPath}: PackagePaths) {
  if (!(await ports.exists(nfpmBinaryPath))) throw new Error('Missing nFPM. Run sh bin/install-nfpm.sh.');
  const probe = ports.probe([nfpmBinaryPath, '--version']);
  if (probe.kind === 'unavailable') throw new Error('Could not start nFPM version probe', {cause: probe.cause});
  verifyNfpmVersion(probe.result);
}

function buildPackages(
  ports: Pick<PackagePorts, 'build'>,
  {nfpmBinaryPath}: PackagePaths,
  plan: ReturnType<typeof planPackages>
) {
  for (const {format, output, version: packageVersion} of plan.jobs) {
    const build = ports.build({
      command: [nfpmBinaryPath, 'package', '-f', plan.config, '-p', format, '-t', output],
      env: {...plan.env, PACKAGE_VERSION: packageVersion}
    });
    if (build.kind === 'unavailable') throw new Error(`Could not start nFPM for ${output}`, {cause: build.cause});
    if (!build.result) throw new Error(`nFPM failed to create ${output}`);
  }
}

/** Example: packageLinux('arm64') builds both formats from linux-arm64-unpacked. */
export async function packageLinux(label: string = process.arch, options: PackageOptions = {}) {
  const ports = options.ports ?? bunPorts;
  const staging = options.staging ?? bunStaging;
  const paths = options.paths ?? defaultPaths();
  const target = linuxTarget(label);
  const entry = await selectElectronEntry(target.stage, ports);
  if (entry === path.join(target.stage, 'hyper-electron')) await verifyLinuxLauncher(target.stage, ports);
  const sandboxHelper = await staging.validateSandboxHelper(target);
  const [electron, chromeSandbox, bun, template] = await Promise.all([
    ports.header(entry),
    ports.header(sandboxHelper),
    ports.header(path.join(target.stage, 'resources/bin/bun')),
    ports.text(paths.templatePath)
  ]);
  await probeNfpm(ports, paths);
  const {packageStage, iconStage, cleanup} = await staging.copyPackageStage(target);
  try {
    await staging.makePackageStageAccessible(packageStage);
    await staging.removePackageStageSandboxHelper(packageStage);
    const iconRender = ports.build({
      command: [
        paths.electronBinaryPath,
        '--no-sandbox',
        '--disable-gpu',
        '--ozone-platform=headless',
        paths.iconRendererPath,
        paths.iconSourcePath,
        iconStage
      ],
      env: {}
    });
    if (iconRender.kind === 'unavailable') {
      throw new Error('Could not start Linux icon renderer', {cause: iconRender.cause});
    }
    if (!iconRender.result) throw new Error(`Could not render Linux icons from ${paths.iconSourcePath}`);
    const plan = planPackages({
      target,
      packageStage,
      iconStage,
      sandboxHelper,
      electron,
      chromeSandbox,
      bun,
      template,
      version,
      weeklyTag: options.weeklyTag
    });
    await ports.write(plan.config, plan.manifest);
    buildPackages(ports, paths, plan);
  } finally {
    await cleanup();
  }
}

if (import.meta.main) {
  const [label, weeklyTag, ...unexpected] = process.argv.slice(2);
  if (unexpected.length > 0) throw new Error('Unexpected package option');
  await packageLinux(label, {weeklyTag});
}
