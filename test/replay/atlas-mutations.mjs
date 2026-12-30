/**
 * @file Run injected crop-digest controls without rewriting the working tree.
 * Run bun run test:atlas:mutations from the repository root.
 */
import {spawnSync} from 'node:child_process';

const controls = ['constant', 'whole', 'stale'];
const regression = 'different crop bytes survive identical full-frame inputs';

if (import.meta.main) {
  for (const control of controls) {
    const run = spawnSync(process.execPath, ['test', '--isolate', 'test/unit/atlas-browser.test.ts'], {
      env: {...process.env, ATLAS_CONTROL: control},
      encoding: 'utf8'
    });
    const output = run.stdout + run.stderr;
    if (run.status !== 1 || !output.includes(regression)) {
      throw new Error(`Unexpected result for ${control} digest\n${output}`);
    }
    console.log(`Rejected injected ${control} digest`);
  }
}
