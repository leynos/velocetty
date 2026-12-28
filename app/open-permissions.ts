/**
 * @file Keep operating-system open permits and directory launch grants per window.
 * Inspection queries do not change either multiset; the explicit open command
 * consumes one permit before awaiting filesystem inspection.
 */
import type {WebContents} from 'electron';

/** A file inspection describes filesystem state without exposing transport data. */
export type OpenInspection =
  | Readonly<{kind: 'described'; directory: boolean; executable: boolean}>
  | Readonly<{kind: 'not-permitted'}>
  | Readonly<{kind: 'missing'}>
  | Readonly<{kind: 'denied'}>
  | Readonly<{kind: 'unavailable'}>;

export type InspectionResult = Exclude<OpenInspection, {kind: 'not-permitted'}>;
type Grants<Owner extends object> = WeakMap<Owner, Map<string, number>>;

export type OpenPermissionStore<Owner extends object> = Readonly<{
  permitOpen(owner: Owner, path: string): void;
  hasOpenPermission(owner: Owner, path: string): boolean;
  inspectOpenPath(
    owner: Owner,
    path: string,
    inspect: (path: string) => Promise<InspectionResult>
  ): Promise<OpenInspection>;
  consumeOpenPermission(
    owner: Owner,
    path: string,
    inspect: (path: string) => Promise<InspectionResult>
  ): Promise<OpenInspection>;
  takeDirectory(owner: Owner, path: string): boolean;
  restoreDirectory(owner: Owner, path: string): void;
}>;

function grant<Owner extends object>(store: Grants<Owner>, owner: Owner, path: string) {
  const paths = store.get(owner) ?? new Map<string, number>();
  paths.set(path, (paths.get(path) ?? 0) + 1);
  store.set(owner, paths);
}

function hasGrant<Owner extends object>(store: Grants<Owner>, owner: Owner, path: string) {
  return (store.get(owner)?.get(path) ?? 0) > 0;
}

function consume<Owner extends object>(store: Grants<Owner>, owner: Owner, path: string) {
  const paths = store.get(owner);
  const count = paths?.get(path);
  if (!paths || !count) return false;
  if (count === 1) paths.delete(path);
  else paths.set(path, count - 1);
  if (paths.size === 0) store.delete(owner);
  return true;
}

/** Example: two OS events for one path allow two independent open commands. */
export function createOpenPermissionStore<Owner extends object>(): OpenPermissionStore<Owner> {
  const inspections: Grants<Owner> = new WeakMap();
  const directories: Grants<Owner> = new WeakMap();

  return {
    permitOpen(owner, path) {
      grant(inspections, owner, path);
    },
    hasOpenPermission(owner, path) {
      return hasGrant(inspections, owner, path);
    },
    async inspectOpenPath(owner, path, inspect) {
      if (!hasGrant(inspections, owner, path)) return {kind: 'not-permitted'};
      return inspect(path);
    },
    async consumeOpenPermission(owner, path, inspect) {
      if (!consume(inspections, owner, path)) return {kind: 'not-permitted'};
      const result = await inspect(path);
      if (result.kind === 'described' && result.directory) grant(directories, owner, path);
      return result;
    },
    takeDirectory(owner, path) {
      return consume(directories, owner, path);
    },
    restoreDirectory(owner, path) {
      grant(directories, owner, path);
    }
  };
}

/** Production store is keyed by WebContents; tests create isolated stores. */
export const openPermissions = createOpenPermissionStore<WebContents>();
export const permitOpen = openPermissions.permitOpen;
export const takeDirectory = openPermissions.takeDirectory;
export const restoreDirectory = openPermissions.restoreDirectory;
