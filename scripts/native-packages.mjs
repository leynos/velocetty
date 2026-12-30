/** @file Finds installed packages that ship a Node native add-on. */
import {readdirSync, realpathSync, statSync} from 'node:fs';
import {isBuiltin} from 'node:module';
import path from 'node:path';

const isNativeAddonFile = (entry) => entry.name === 'binding.gyp' || entry.name.endsWith('.node');

const isSearchablePackageDirectory = (entry) => entry.isDirectory() && entry.name !== 'node_modules';

const containsNativeAddon = (packageDirectory) =>
  readdirSync(packageDirectory, {withFileTypes: true}).some(
    (entry) =>
      isNativeAddonFile(entry) ||
      (isSearchablePackageDirectory(entry) && containsNativeAddon(path.join(packageDirectory, entry.name)))
  );

const packageDirectories = (nodeModulesDirectory) => {
  let entries;
  try {
    entries = readdirSync(nodeModulesDirectory, {withFileTypes: true});
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const entryPath = path.join(nodeModulesDirectory, entry.name);
    if (entry.name.startsWith('@')) {
      try {
        return readdirSync(entryPath, {withFileTypes: true})
          .filter((packageEntry) => packageEntry.isDirectory() || packageEntry.isSymbolicLink())
          .map((packageEntry) => ({
            directory: path.join(entryPath, packageEntry.name),
            name: `${entry.name}/${packageEntry.name}`
          }));
      } catch {
        return [];
      }
    }

    return entry.isDirectory() || entry.isSymbolicLink() ? [{directory: entryPath, name: entry.name}] : [];
  });
};

const packageRoot = (directory) => {
  try {
    return statSync(directory).isDirectory() ? realpathSync(directory) : null;
  } catch {
    return null;
  }
};

// Use real paths so linked dependencies can form cycles without repeated scans.
// Keep every incoming name, including aliases of the same package.
function installedPackages(root) {
  const packages = new Map();
  function visit({directory, name}, owner) {
    const location = packageRoot(directory);
    if (!location) return;
    let entry = packages.get(location);
    if (!entry) {
      entry = {names: new Set(), owners: new Set(), native: containsNativeAddon(location)};
      packages.set(location, entry);
      for (const child of packageDirectories(path.join(location, 'node_modules'))) visit(child, entry);
    }
    entry.names.add(name);
    if (owner) entry.owners.add(owner);
  }
  const roots = ['', 'app'].flatMap((prefix) => packageDirectories(path.join(root, prefix, 'node_modules')));
  for (const item of roots) visit(item);
  return [...packages.values()];
}

/**
 * Include both native dependencies and packages containing them.
 * For example, parent/node_modules/child/build/addon.node marks both names.
 */
export const findNativePackages = (rootDirectory) => {
  const native = new Set(installedPackages(rootDirectory).filter((entry) => entry.native));
  // Set iteration visits newly added owners once, including transitive ones.
  for (const entry of native) {
    for (const owner of entry.owners) native.add(owner);
  }
  return new Set([...native].flatMap((entry) => [...entry.names]));
};

const packageName = (specifier) => {
  if (specifier.startsWith('@')) {
    return specifier.split('/').slice(0, 2).join('/');
  }

  return specifier.split('/')[0];
};

/** Whether a package specifier names an installed package with native code. */
const isNativePackageImport = (specifier, nativePackages) => nativePackages.has(packageName(specifier));

const alwaysPrivileged = /^(?:electron|@electron\/remote)(?:$|\/)/;

/** Whether a renderer import can only run in the trusted main process. */
export const isPrivilegedRendererImport = (specifier, nativePackages) =>
  specifier.startsWith('node:') ||
  isBuiltin(specifier) ||
  alwaysPrivileged.test(specifier) ||
  specifier.endsWith('.node') ||
  isNativePackageImport(specifier, nativePackages);
