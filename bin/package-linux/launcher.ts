/**
 * @file Select and validate staged Electron launchers for the Linux package driver.
 * Path selection stays separate from the WSLg launcher and helper checks.
 */
import path from 'node:path';

export type LauncherFiles = Readonly<{
  exists: (file: string) => Promise<boolean>;
  text: (file: string) => Promise<string>;
  access: (file: string, permission: 'read' | 'execute') => Promise<void>;
}>;

/** Example: a stage with hyper-electron selects that runtime for the ELF check. */
export async function selectElectronEntry(stage: string, files: Pick<LauncherFiles, 'exists'>) {
  const runtime = path.join(stage, 'hyper-electron');
  return (await files.exists(runtime)) ? runtime : path.join(stage, 'hyper');
}

/** Example: verifyLinuxLauncher(stage, files) checks the executable WSLg wrapper and its helpers. */
export async function verifyLinuxLauncher(stage: string, files: LauncherFiles): Promise<void> {
  const entry = path.join(stage, 'hyper');
  const runtime = path.join(stage, 'hyper-electron');
  const bin = path.join(stage, 'resources/bin');
  await Promise.all([
    files.access(entry, 'execute'),
    files.access(runtime, 'execute'),
    files.access(path.join(bin, 'hyper-start.mjs'), 'read'),
    files.access(path.join(bin, 'hyper-ozone.mjs'), 'read')
  ]);
  const launcher = await files.text(path.join(bin, 'hyper-launch'));
  if (!launcher || (await files.text(entry)) !== launcher) throw new Error('Unexpected Linux launcher');
}
