/**
 * @file Run isolated crop digest controls without rewriting the working tree.
 * Run bun run test:atlas:mutations from the repository root.
 */
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';

const substitutions = new Map([
  ['constant', "digest(Buffer.from('constant'))"],
  ['whole', 'digest(png)'],
  ['stale', '(previousHash ??= digest(crop))']
]);

if (import.meta.main) {
  for (const control of substitutions.keys()) {
    const run = spawnSync(
      process.execPath,
      ['test', '--preload', import.meta.path, 'test/unit/atlas-browser.test.ts'],
      {
        env: {...process.env, ATLAS_CONTROL: control},
        encoding: 'utf8'
      }
    );
    const output = run.stdout + run.stderr;
    if (run.status !== 1 || !output.includes('(fail) different crop bytes survive identical full-frame inputs')) {
      throw new Error(`Unexpected result for ${control}\n${output}`);
    }
    console.log(`Rejected ${control} digest`);
  }
} else {
  const replacement = substitutions.get(process.env.ATLAS_CONTROL);
  if (!replacement) throw new Error('Unknown atlas control');
  Bun.plugin({
    name: 'atlas-crop-control',
    setup(build) {
      build.onLoad({filter: /atlas-trial\.ts$/}, async ({path}) => {
        const source = await readFile(path, 'utf8');
        const contents = source.replace('glyphHash: digest(crop)', `glyphHash: ${replacement}`);
        if (contents === source) throw new Error('Missing atlas digest expression');
        return {contents: `let previousHash;\n${contents}`, loader: 'ts'};
      });
    }
  });
}
