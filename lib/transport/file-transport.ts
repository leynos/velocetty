/** @file Validate the two file capabilities before application code sees their results. */
import {fileResponses} from '@shared/ipc/responses';
import {openFileArguments} from '@shared/ipc/requests';
import {bridge} from './window-bridge';

/** Example: an unavailable configured sound resolves to null. */
export async function readBell() {
  return fileResponses.readBell.parse(await bridge().readBell());
}

/** Example: an approved directory reports its kind without exposing its contents. */
export async function describeOpenFile(path: string) {
  const [file] = openFileArguments.parse([path]);
  return fileResponses.describeOpenFile.parse(await bridge().describeOpenFile(file));
}
