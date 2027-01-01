/**
 * @file Launch Windows config editing through a trusted system executable.
 *
 * Resolve `SystemRoot` and run its `System32\\notepad.exe` with the config path
 * as one literal argument. This avoids shell parsing and PATH lookup (CWE-426).
 * `app/config/open.ts` delegates the Windows fallback here; the composition
 * root in `app/start.ts` wires `openConfig` into the command table.
 */
import {type ChildProcess, execFile} from 'node:child_process';
import {isString} from '../utils/runtime-guards';
import path from 'node:path';

export type MachineRoot = string | null | Readonly<{kind: 'read-error'}>;

export type LaunchEditorFailure =
  | 'registry-read-error'
  | 'missing-system-root'
  | 'invalid-system-root'
  | 'child-error'
  | 'unexpected-error';

export type LaunchEditorDiagnostic = Readonly<{
  operation: 'launch-editor';
  reason: LaunchEditorFailure;
}>;

type LaunchEditorDiagnosticSink = (diagnostic: LaunchEditorDiagnostic) => void;

const logDiagnostic: LaunchEditorDiagnosticSink = ({operation, reason}) => {
  console.warn(`${operation}: ${reason}`);
};

/**
 * Resolve on launch so Preferences can return while the editor remains open.
 * Diagnostics carry only fixed operation and failure labels.
 *
 * @example await launchEditor(cfgPath, readMachineRoot) // true on spawn
 */
export const launchEditor = async (
  file: string,
  readMachineRoot: () => MachineRoot,
  launch = (editor: string, args: string[]): ChildProcess => execFile(editor, args),
  reportDiagnostic: LaunchEditorDiagnosticSink = logDiagnostic
): Promise<boolean> => {
  const report = (reason: LaunchEditorFailure) => {
    try {
      reportDiagnostic({operation: 'launch-editor', reason});
    } catch {
      // Diagnostic reporting must not change whether the editor launch succeeded.
    }
  };

  try {
    const root = readMachineRoot();
    if (root === null) {
      report('missing-system-root');
      return false;
    }
    if (!isString(root)) {
      report('registry-read-error');
      return false;
    }
    if (!/^[a-z]:[\\/]/i.test(root)) {
      report('invalid-system-root');
      return false;
    }
    const child = launch(path.win32.join(root, 'System32', 'notepad.exe'), [file]);
    return await new Promise<boolean>((resolve) => {
      child.once('error', () => {
        report('child-error');
        resolve(false);
      });
      child.once('spawn', () => resolve(true));
    });
  } catch {
    report('unexpected-error');
    return false;
  }
};
