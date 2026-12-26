/** @file Launch the Windows configuration editor without shell or PATH lookup. */
import {type ChildProcess, execFile} from 'node:child_process';
import path from 'node:path';

/** Resolve on launch so Preferences can return while the editor remains open.
 * @example await launchEditor(cfgPath, readMachineRoot) // true on spawn
 */
export const launchEditor = async (
  file: string,
  readMachineRoot: () => string | null,
  launch = (editor: string, args: string[]): ChildProcess => execFile(editor, args)
): Promise<boolean> => {
  try {
    const root = readMachineRoot();
    if (root === null || !/^[a-z]:[\\/]/i.test(root)) return false;
    const child = launch(path.win32.join(root, 'System32', 'notepad.exe'), [file]);
    return await new Promise<boolean>((resolve) => {
      child.once('error', () => resolve(false));
      child.once('spawn', () => resolve(true));
    });
  } catch {
    return false;
  }
};
