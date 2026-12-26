/** @file Run against the matching executable and built Electron entry for each revision. */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {liveContexts} from '../contexts';
import {installProbe} from '../probe';
import {rates, recap} from './frames';
import {measure} from './measure';

const [destination, entry, binary, backend] = process.argv.slice(2);
if (!destination || !entry || !binary) throw new Error('Expected destination, entry and Electron');
if (!['webgl', 'canvas', 'dom'].includes(backend)) throw new Error('Specify a renderer');
await mkdir(destination);
const profile = await createIsolatedE2EEnvironment();
await profile.seedFile({
  configDir: profile.velocettyConfigDir,
  fileName: 'config.json5',
  contents: JSON.stringify({
    config: {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc', '-c', 'exec sleep 180'],
      webGLRenderer: backend === 'webgl',
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14
    },
    plugins: [],
    localPlugins: []
  })
});
const app = await _electron.launch({
  executablePath: binary,
  args: ['--no-sandbox', '--use-angle=swiftshader', entry],
  env: {...profile.env, RUN_E2E: '1'}
});
try {
  const page = await app.firstWindow({timeout: 90_000});
  await waitForRendererReady(page, 45_000);
  await installProbe(page);
  await page.waitForTimeout(1500);
  const contexts = await liveContexts(page);
  const rows = await page.locator('.xterm-rows').count();
  const fallback = rows ? 'dom' : 'canvas';
  const actual = contexts ? 'webgl' : fallback;
  if (actual !== backend) throw new Error('Unexpected renderer ' + actual);
  for (const rate of rates) {
    const result = await page.evaluate(measure, {frames: recap(), rate});
    const distinct = new Set(result.renders.map((event) => event.stamp).filter((stamp) => stamp?.length === 2)).size;
    await writeFile(path.join(destination, String(rate) + '.json'), JSON.stringify({actual, distinct, ...result}));
    console.log(actual, rate, result.writes, result.parsed.length, result.renders.length);
  }
} finally {
  await app.close();
  await profile.cleanup();
}
