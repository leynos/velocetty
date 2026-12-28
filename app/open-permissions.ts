/**
 * @file Count one-use file inspections and directory launches per window.
 * A second OS event can arrive while the first file is still being inspected.
 * Consume before awaiting I/O so concurrent requests cannot reuse an event.
 */
import {warnRenderer, type RendererWarning} from './renderer-warning';
import type {WebContents} from 'electron';

type Grants = WeakMap<WebContents, Map<string, number>>;
const inspections: Grants = new WeakMap();
const directories: Grants = new WeakMap();

function grant(store: Grants, owner: WebContents, path: string) {
  const paths = store.get(owner) ?? new Map<string, number>();
  paths.set(path, (paths.get(path) ?? 0) + 1);
  store.set(owner, paths);
}

function consume(store: Grants, owner: WebContents, path: string) {
  const paths = store.get(owner);
  const count = paths?.get(path);
  if (!paths || !count) return false;
  if (count === 1) paths.delete(path);
  else paths.set(path, count - 1);
  if (paths.size === 0) store.delete(owner);
  return true;
}

/** Example: two OS events for the same path allow two independent inspections. */
export function permitOpen(owner: WebContents, path: string) {
  grant(inspections, owner, path);
}

type Inspect = (path: string) => Promise<{directory: boolean; executable: boolean} | null>;

/** Example: inspecting an approved directory permits one session in that directory. */
export async function consumeOpenPermission(
  owner: WebContents,
  path: string,
  inspect: Inspect,
  warn: RendererWarning = warnRenderer
) {
  if (!consume(inspections, owner, path)) {
    warn('window:openFile', 'denied');
    return null;
  }
  const description = await inspect(path);
  if (description?.directory) grant(directories, owner, path);
  return description;
}

/** Example: a second request for the same directory needs another OS event. */
export function takeDirectory(owner: WebContents, path: string) {
  return consume(directories, owner, path);
}
