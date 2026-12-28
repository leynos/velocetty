/** @file Finds installed packages that ship a Node native add-on. */
import {readdirSync, statSync} from 'node:fs';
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

/**
 * Return package names with native binaries from installed root and app deps.
 *
 * Example: a package with `prebuilds/linux/addon.node` is included even when
 * its binary is not at the package root.
 */
export const findNativePackages = (rootDirectory) => {
  const nodeModulesDirectories = ['node_modules', path.join('app', 'node_modules')].map((relativePath) =>
    path.join(rootDirectory, relativePath)
  );
  const nativePackages = new Set();
  const scannedDirectories = new Set();

  for (const nodeModulesDirectory of nodeModulesDirectories) {
    for (const {directory, name} of packageDirectories(nodeModulesDirectory)) {
      let realDirectory;
      try {
        if (!statSync(directory).isDirectory()) {
          continue;
        }
        realDirectory = path.resolve(directory);
      } catch {
        continue;
      }

      if (scannedDirectories.has(realDirectory)) {
        continue;
      }
      scannedDirectories.add(realDirectory);

      if (containsNativeAddon(directory)) {
        nativePackages.add(name);
      }
    }
  }

  return nativePackages;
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
