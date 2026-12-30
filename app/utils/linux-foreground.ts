/** @file Linux procfs adapter for PTY foreground executable lookup. */
import {readFileSync, readlinkSync} from 'node:fs';

type ProcFiles = {
  readStat: (pid: number) => string;
  executable: (group: number) => string;
  children: (group: number) => string;
};
const proc: ProcFiles = {
  readStat: (pid) => readFileSync(`/proc/${pid}/stat`, 'utf8'),
  executable: (group) => readlinkSync(`/proc/${group}/exe`),
  children: (group) => readFileSync(`/proc/${group}/task/${group}/children`, 'utf8')
};

function groupId(stat: string, index: 2 | 5): number {
  const end = stat.lastIndexOf(')');
  if (end === -1) throw new Error('Missing command field');
  const group = Number(stat.slice(end + 2).split(' ')[index]);
  if (!Number.isSafeInteger(group) || group <= 0) throw new Error('Missing process group');
  return group;
}

/** Example: a command name containing a closing parenthesis does not shift field eight. */
export function foregroundGroup(stat: string): number {
  return groupId(stat, 5);
}

function checkForegroundChildren(group: number, files: ProcFiles) {
  // A shell without job control can delegate input without changing tpgid.
  for (const entry of files.children(group).trim().split(/\s+/u)) {
    if (!entry) continue;
    const child = Number(entry);
    if (!Number.isSafeInteger(child) || child <= 0) throw new Error('Invalid child PID');
    if (groupId(files.readStat(child), 2) === group) {
      throw new Error('Ambiguous foreground reader');
    }
  }
}

/** Example: refuse a Bash leader waiting for PowerShell in the same foreground group. */
export function linuxForeground(pid: number, files: ProcFiles = proc): string {
  const group = foregroundGroup(files.readStat(pid));
  const executable = files.executable(group);
  checkForegroundChildren(group, files);
  if (foregroundGroup(files.readStat(pid)) !== group) throw new Error('Foreground changed');
  return executable;
}
