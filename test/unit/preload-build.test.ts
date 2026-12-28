/** @file Verify the isolated production and E2E preload bundle boundaries. */
import {expect, setDefaultTimeout, test} from 'bun:test';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import path from 'node:path';

import {createPreloadBuildOptions} from '../../build/esbuild/run-esbuild';
import {preloadPath} from '../../app/ui/terminal-window';

setDefaultTimeout(60_000);

const buildText = async (kind: 'production' | 'e2e'): Promise<string> => {
  const result = await build({...createPreloadBuildOptions({rootDir: process.cwd(), kind}), write: false});
  return result.outputFiles.find((file) => file.path.endsWith('.cjs'))?.text ?? '';
};

test('the production preload bundle excludes the test shortcut probe', async () => {
  const production = await buildText('production');

  expect(production).not.toContain('shortcutProbe');
  expect(production).not.toContain('RUN_E2E');
  expect(production).not.toContain('pressToken');
  expect(production).not.toContain('velocetty-e2e-press-complete');
  expect(production).not.toContain('createPressRecorder');
});

test('the separate E2E preload bundle retains shortcut attribution', async () => {
  const e2e = await buildText('e2e');

  expect(e2e).toContain('shortcutProbe');
  expect(e2e).toContain('pressToken');
  expect(e2e).toContain('velocetty-e2e-press-complete');
});

test('RUN_E2E selects the dedicated preload without changing the production path', () => {
  const appPath = path.join(path.sep, 'opt', 'velocetty', 'app');

  expect(preloadPath(appPath, false)).toBe(path.join(appPath, 'preload.cjs'));
  expect(preloadPath(appPath, true)).toBe(path.join(appPath, 'preload.e2e.cjs'));
});

test('both preload bundles live in the directory packaged by electron-builder', async () => {
  const source = await readFile(path.join(process.cwd(), 'electron-builder.json'), 'utf8');
  const config: unknown = JSON.parse(source);

  expect(config).toMatchObject({directories: {app: 'dist/app'}});
  for (const kind of ['production', 'e2e'] as const) {
    const filename = kind === 'production' ? 'preload.cjs' : 'preload.e2e.cjs';
    expect(createPreloadBuildOptions({rootDir: process.cwd(), kind}).outfile).toBe(
      path.join(process.cwd(), 'dist', 'app', filename)
    );
  }
});

test('the E2E prepare step rebuilds when either preload bundle is missing', async () => {
  const source = await readFile(path.join(process.cwd(), 'bin', 'ensure-e2e-dev-target.mjs'), 'utf8');

  expect(source).toContain("'dist/app/preload.cjs'");
  expect(source).toContain("'dist/app/preload.e2e.cjs'");
});
