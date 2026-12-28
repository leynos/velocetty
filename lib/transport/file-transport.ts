/** @file Validate the two file capabilities before application code sees their results. */
import {fileResponses} from '@shared/ipc/responses';
import {openPathArguments} from '@shared/ipc/requests';
import {bridge} from './window-bridge';

/** Example: an unavailable configured sound resolves to null. */
export async function readBell() {
  return fileResponses.readBell.parse(await bridge().readBell());
}

/** Example: a permitted path reports its kind without consuming its open grant. */
export async function inspectOpenPath(path: string) {
  const [file] = openPathArguments.parse([path]);
  return fileResponses.inspectOpenPath.parse(await bridge().inspectOpenPath(file));
}

/** Example: opening a directory consumes its event grant and permits one launch. */
export async function openPermittedPath(path: string) {
  const [file] = openPathArguments.parse([path]);
  return fileResponses.openPermittedPath.parse(await bridge().openPermittedPath(file));
}
