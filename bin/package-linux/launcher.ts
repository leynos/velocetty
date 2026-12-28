/**
 * @file Locate the staged Electron executable for the Linux package driver.
 * A wrapped build must expose the public launcher and the helpers it uses on WSLg.
 */
import path from 'node:path';

export type LauncherFiles = Readonly<{
  exists: (file: string) => Promise<boolean>;
  text: (file: string) => Promise<string>;
  access: (file: string, permission: 'read' | 'execute') => Promise<void>;
}>;

/** Example: a verified WSLg stage returns the hyper-electron path for the ELF check. */
export async function electronEntry(stage: string, files: LauncherFiles) {
  const entry = path.join(stage, 'hyper');
  const runtime = path.join(stage, 'hyper-electron');
  if (!(await files.exists(runtime))) return entry;
  const bin = path.join(stage, 'resources/bin');
  await Promise.all([
    files.access(entry, 'execute'),
    files.access(runtime, 'execute'),
    files.access(path.join(bin, 'hyper-start.mjs'), 'read'),
    files.access(path.join(bin, 'hyper-ozone.mjs'), 'read')
  ]);
  const launcher = await files.text(path.join(bin, 'hyper-launch'));
  if (!launcher || (await files.text(entry)) !== launcher) throw new Error('Unexpected Linux launcher');
  return runtime;
}
