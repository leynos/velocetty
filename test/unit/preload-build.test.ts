/** @file Verify the isolated production and E2E preload bundle boundaries. */
import {expect, setDefaultTimeout, test} from 'bun:test';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import path from 'node:path';

import {createPreloadBuildOptions, watchPreloads} from '../../build/esbuild/run-esbuild';
import {preloadPath} from '../../app/ui/terminal-window';
import {ensureDevelopmentTarget, requiredTargetFiles} from '../../bin/ensure-e2e-dev-target.mjs';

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

test('E2E preparation rebuilds for either missing preload and skips complete output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'velocetty-e2e-prepare-'));
  try {
    await mkdir(path.join(root, 'app/node_modules'), {recursive: true});
    for (const relative of requiredTargetFiles) {
      const file = path.join(root, relative);
      await mkdir(path.dirname(file), {recursive: true});
      await writeFile(file, 'fixture');
    }
    for (const missing of [null, 'dist/app/preload.cjs', 'dist/app/preload.e2e.cjs']) {
      if (missing) await rm(path.join(root, missing));
      const commands: string[] = [];
      ensureDevelopmentTarget(root, (description: string) => {
        commands.push(description);
        if (missing) writeFileSync(path.join(root, missing), 'rebuilt');
      });
      expect(commands).toEqual(
        missing ? ['Build Hyper app and renderer artefacts', 'Compile Electron main-process output'] : []
      );
      if (missing) {
        const rebuilt = await readFile(path.join(root, missing), 'utf8');
        expect(rebuilt).toBe('rebuilt');
      }
    }
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('watching a shared preload dependency refreshes both isolated bundles', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'velocetty-preload-watch-'));
  const preload = path.join(root, 'preload');
  await mkdir(preload);
  await writeFile(path.join(preload, 'shared.ts'), 'export const marker = "before";');
  for (const entry of ['index.ts', 'e2e.ts']) {
    await writeFile(path.join(preload, entry), 'import {marker} from "./shared"; console.log(marker);');
  }
  const contexts = await watchPreloads(root);
  const bundles = ['preload.cjs', 'preload.e2e.cjs'].map((file) => path.join(root, 'dist/app', file));
  const contains = async (marker: string) => {
    const texts = await Promise.all(bundles.map((file) => readFile(file, 'utf8').catch(() => '')));
    return texts.every((text) => text.includes(marker));
  };
  const waitForMarker = async (marker: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contains(marker)) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };
  try {
    expect(await waitForMarker('before')).toBe(true);
    await writeFile(path.join(preload, 'shared.ts'), 'export const marker = "after";');
    expect(await waitForMarker('after')).toBe(true);
  } finally {
    await Promise.all(contexts.map((buildContext) => buildContext.dispose()));
    await rm(root, {recursive: true, force: true});
  }
});
