#!/usr/bin/env bun

/**
 * @file Ensures development Electron target artefacts exist before fast E2E runs.
 * Invariant: `dist/app/` must contain runnable app entrypoints for direct
 * Electron CLI launches used by development-lane E2E tests.
 */

import {spawnSync} from 'node:child_process';
import {cpSync, existsSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
export const requiredTargetFiles = [
  'dist/app/index.mjs',
  'dist/app/e2e-entry.mjs',
  'dist/app/index.html',
  'dist/app/package.json',
  'dist/app/renderer/bundle.js',
  'dist/app/preload.cjs',
  'dist/app/preload.e2e.cjs'
];

const clearStaleTsBuildInfo = (rootDir) => {
  const tsBuildInfoPath = path.join(rootDir, 'dist/app/tsconfig.tsbuildinfo');
  if (existsSync(tsBuildInfoPath)) {
    rmSync(tsBuildInfoPath);
  }
};

const ensureTargetNodeModules = (rootDir) => {
  const targetNodeModulesPath = path.join(rootDir, 'dist/app/node_modules');
  const appNodeModulesPath = path.join(rootDir, 'app/node_modules');
  if (existsSync(targetNodeModulesPath)) {
    return;
  }

  if (!existsSync(appNodeModulesPath)) {
    throw new Error('[e2e:prepare] app/node_modules is required to run the development Electron target.');
  }

  const symlinkTarget = path.relative(path.dirname(targetNodeModulesPath), appNodeModulesPath);

  try {
    symlinkSync(symlinkTarget, targetNodeModulesPath, process.platform === 'win32' ? 'junction' : 'dir');
    console.log('[e2e:prepare] Linked dist/app/node_modules to app/node_modules.');
    return;
  } catch (error) {
    console.warn('[e2e:prepare] Could not create node_modules symlink, falling back to copy.', error);
  }

  cpSync(appNodeModulesPath, targetNodeModulesPath, {recursive: true, dereference: false});
  console.log('[e2e:prepare] Copied app/node_modules into dist/app/node_modules.');
};

const getMissingTargetFiles = (rootDir) => {
  return requiredTargetFiles.filter((relativePath) => !existsSync(path.join(rootDir, relativePath)));
};

const runBunCommand = (description, args, rootDir) => {
  console.log(`[e2e:prepare] ${description}`);
  const result = spawnSync(process.execPath, args, {
    cwd: rootDir,
    env: process.env,
    stdio: 'inherit'
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`Command failed (${description}) with exit code ${result.status ?? 1}.`);
  }
};

export const ensureDevelopmentTarget = (rootDir = repositoryRoot, runCommand = runBunCommand) => {
  const missingBeforeBuild = getMissingTargetFiles(rootDir);
  if (missingBeforeBuild.length === 0) {
    ensureTargetNodeModules(rootDir);
    console.log('[e2e:prepare] Development app output already present.');
    return;
  }

  console.log(
    `[e2e:prepare] Missing development app output artefacts (${missingBeforeBuild.join(', ')}). Rebuilding dist/app for E2E.`
  );

  runCommand(
    'Build Hyper app and renderer artefacts',
    ['./build/esbuild/build.ts', '--mode=production', '--target=hyper-app,renderer'],
    rootDir
  );

  clearStaleTsBuildInfo(rootDir);

  runCommand('Compile Electron main-process output', ['x', 'tsgo', '--project', 'app/tsconfig.json'], rootDir);

  ensureTargetNodeModules(rootDir);

  const missingAfterBuild = getMissingTargetFiles(rootDir);
  if (missingAfterBuild.length > 0) {
    throw new Error(
      `[e2e:prepare] Development app output is still incomplete after rebuild. Missing: ${missingAfterBuild.join(', ')}`
    );
  }

  console.log('[e2e:prepare] Development app output rebuild complete.');
};

if (import.meta.main) ensureDevelopmentTarget();
