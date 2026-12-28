/**
 * @file Package a staged Linux build with nFPM. Run bun bin/package-linux.ts after make build-fast.
 * Supply the verified launcher and binary headers to the planner, then execute its jobs in order.
 */
import {constants} from 'node:fs';
import {access} from 'node:fs/promises';
import path from 'node:path';

import {version} from '../app/package.json';
import {electronEntry, type LauncherFiles} from './package-linux/launcher';
import {verifyNfpmVersion, type ProcessResult} from './package-linux/nfpm';
import {linuxTarget, planPackages} from './package-linux/plan';

export {packageArchitecture} from './package-linux/plan';

export type PackagePorts = LauncherFiles &
  Readonly<{
    header: (file: string) => Promise<Uint8Array>;
    write: (file: string, contents: string) => Promise<void>;
    spawn: (command: string[], env?: Record<string, string>) => ProcessResult;
  }>;

const bunPorts: PackagePorts = {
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
export async function packageLinux(label: string = process.arch, ports: PackagePorts = bunPorts) {
  const target = linuxTarget(label);
  const entry = await electronEntry(target.stage, ports);
  const [electron, bun, template] = await Promise.all([
    ports.header(entry),
    ports.header(path.join(target.stage, 'resources/bin/bun')),
    ports.text('build/linux/nfpm.yaml')
  ]);
  const plan = planPackages({target, electron, bun, template, version});
  const nfpm = path.resolve('target/bin/nfpm');
  if (!(await ports.exists(nfpm))) throw new Error('Missing nFPM. Run sh bin/install-nfpm.sh.');
  verifyNfpmVersion(ports.spawn([nfpm, '--version']));
  await ports.write(plan.config, plan.manifest);
  for (const {format, output} of plan.jobs) {
    const result = ports.spawn([nfpm, 'package', '-f', plan.config, '-p', format, '-t', output], plan.env);
    if (!result.success) throw new Error(`nFPM failed to create ${output}`);
  }
}

if (import.meta.main) await packageLinux(process.argv[2]);
