/** @file Stage the Linux entry point independently of the optional V8 snapshot. */
import fs from 'node:fs';
import path from 'node:path';
import copySnapshotHook from './cp-snapshot.mjs';

/** Example: stageLinuxLauncher(appOutDir) preserves the ELF for the CLI and package architecture checks. */
export function stageLinuxLauncher(appOutDir) {
  const entry = path.join(appOutDir, 'hyper');
  const runtime = path.join(appOutDir, 'hyper-electron');
  const launcher = path.join(appOutDir, 'resources', 'bin', 'hyper-launch');
  if (fs.existsSync(runtime)) throw new Error('Linux runtime already staged');
  fs.accessSync(launcher, fs.constants.R_OK);
  fs.renameSync(entry, runtime);
  fs.copyFileSync(launcher, entry);
  fs.chmodSync(entry, 0o755);
}

/** Example: electron-builder calls afterPack(context) on each packaged platform. */
export default async function afterPack(context) {
  if (context.electronPlatformName === 'linux') stageLinuxLauncher(context.appOutDir);
  await copySnapshotHook(context);
}
