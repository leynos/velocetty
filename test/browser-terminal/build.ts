/** @file Run with bun test/browser-terminal/build.ts for a static offline fixture. */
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
