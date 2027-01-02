/**
 * @file Builds the static browser terminal fixture in target/browser-terminal-v1.
 *
 * `check.ts` loads this output in Chromium, and `electron.mjs` loads the same
 * files in an isolated Electron window. Set `XTERM_SCOPED_ROOT` to resolve the
 * optional scoped xterm packages from another installed worktree.
 */
import {scopedPackages} from './scoped';
const scopedRoot = process.env.XTERM_SCOPED_ROOT;
export const outdir = 'target/browser-terminal-v1';
const result = await Bun.build({
  entrypoints: ['test/browser-terminal/entry.tsx'],
  target: 'browser',
  plugins: scopedRoot ? [scopedPackages(scopedRoot)] : [],
  outdir,
  define: {'process.env.NODE_ENV': '"production"'}
});
if (!result.success) throw new AggregateError(result.logs, 'Fixture build failed');
await Bun.write(
  outdir + '/index.html',
  '<!doctype html><meta charset="utf-8"><title>Terminal v1</title><link rel="stylesheet" href="entry.css"><main id="root"></main><script src="entry.js"></script>'
);
