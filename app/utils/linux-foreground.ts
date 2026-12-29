/** @file Linux procfs adapter for PTY foreground executable lookup. */
import {readFileSync, readlinkSync} from 'node:fs';

type ProcFiles = {readStat: (pid: number) => string; executable: (group: number) => string};
const proc: ProcFiles = {
  readStat: (pid) => readFileSync(`/proc/${pid}/stat`, 'utf8'),
  executable: (group) => readlinkSync(`/proc/${group}/exe`)
};

/** Example: a command name containing a closing parenthesis does not shift field eight. */
export function foregroundGroup(stat: string): number {
  const end = stat.lastIndexOf(')');
  if (end === -1) throw new Error('Missing command field');
  const fields = stat.slice(end + 2).split(' ');
  const group = Number(fields[5]);
  if (!Number.isSafeInteger(group) || group <= 0) throw new Error('No foreground group');
  return group;
}

/** Example: linuxForeground(42) identifies the foreground executable for PTY leader 42. */
export function linuxForeground(pid: number, files: ProcFiles = proc): string {
  return files.executable(foregroundGroup(files.readStat(pid)));
}
