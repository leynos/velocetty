/** @file Build-level regression check for the renderer's generated CSS. */
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {expect, test} from 'bun:test';
import {build} from 'esbuild';

import {createRendererBuildOptions} from '../../build/esbuild/run-esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('renderer CSS resolves Tailwind directives before shipping', async () => {
  const result = await build({...createRendererBuildOptions('production', root), write: false});
  const css = result.outputFiles.find((file) => file.path.endsWith('bundle.css'))?.text;
  const js = result.outputFiles.find((file) => file.path.endsWith('bundle.js'))?.text;
  expect(css).toBeDefined();
  expect(/@apply\b|@tailwind\b|@reference\b/.test(css ?? '')).toBe(false);
  expect(css).toContain('border-left');
  const scopedClasses = [...(css?.matchAll(/\.([A-Za-z0-9_-]+)\{position:fixed;inset:0/g) ?? [])];
  expect(scopedClasses.length).toBeGreaterThan(0);
  expect(js?.includes(scopedClasses[0]?.[1] ?? '')).toBe(true);
});
