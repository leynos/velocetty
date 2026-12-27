/** @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md. */
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {fingerprint, mismatch} from './compare';
import original from './baseline.json';
import webglPictures from './pictures-6.0.json';
import domPictures from './pictures-dom.json';
import xterm from '../../node_modules/@xterm/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {liveContexts} from './contexts';
import {exerciseLoss} from './loss';
import {hide} from './surfaces';
import {installProbe, snapshot} from './probe';
import manifest from './fixtures/synthetic-v1/manifest.json';

const pictures = process.argv[4] === 'dom' ? domPictures : webglPictures;
const baseline = original.map(({id, signature}) => {
  const current = pictures.find((frame) => frame.id === id);
  if (!current) throw new Error('Missing 5.5 screenshot for ' + id);
  return {id, signature: {cells: signature.cells, picture: current.picture}};
});

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const trace = await readFile(new URL('fixtures/synthetic-v1/trace.bin', import.meta.url));
if (digest(trace) !== manifest.rawBytes.sha256) throw new Error('Fixture hash changed');
const destination = process.argv[2];
if (!destination) throw new Error('Pass a scratch evidence directory');
await mkdir(destination, {recursive: true});

async function setup() {
  const profile = await createIsolatedE2EEnvironment();
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14,
        webGLRenderer: process.argv[4] !== 'dom',
        webGLRendererMaxContexts: 1
      },
      plugins: [],
      localPlugins: []
    })
  });
  const app = await _electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron'),
    args: ['--no-sandbox', '--force-device-scale-factor=1', '--use-angle=swiftshader', 'dist/app/e2e-entry.mjs'],
    env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'}
  });
  return {app, profile};
}

async function prepare(page: Page, home: string) {
  await waitForRendererReady(page, 45_000);
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText(
    'stty -echo -opost; while true; do if test -f "$HOME/go"; then cat "$HOME/block"; rm "$HOME/go"; fi; sleep 0.02; done'
  );
  await page.keyboard.press('Enter');
  await writeFile(path.join(home, 'block'), 'BAUD-PROBE');
  await writeFile(path.join(home, 'go'), '');
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY handshake timed out'
  );
  await installProbe(page);
}

async function deliver(page: Page, home: string, bytes: Buffer, offset: number) {
  await writeFile(path.join(home, 'block'), bytes);
  await writeFile(path.join(home, 'go'), '');
  await waitForCondition(
    () =>
      page.evaluate((target) => {
        const {writes} = globalThis.__baudProbe;
        const text = writes
          .filter((sample) => sample.lag >= 0)
          .map((sample) => sample.data)
          .join('');
        return new TextEncoder().encode(text).length >= target;
      }, offset),
    10_000,
    'Parser checkpoint timed out'
  );
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY acknowledgement missing'
  );
}

async function capturePicture(page: Page, id: string) {
  const screen = page.locator('.xterm-screen').first();
  const first = await screen.screenshot();
  const delayed = digest(first) !== baseline.find((entry) => entry.id === id)?.signature.picture;
  if (delayed) await writeFile(path.join(destination, id + '-first.png'), first);
  const picture = delayed ? await screen.screenshot() : first;
  await writeFile(path.join(destination, id + '.png'), picture);
  const hash = digest(picture);
  return {hash, delayed};
}

async function replay(page: Page, home: string) {
  // Allow the application’s 500 ms debounced fit to finish before pinning geometry.
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    term.resize(12, 4);
    term.reset();
  });
  // Let the reset paint before the trace hides the cursor.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  let start = 0;
  const samples = [];
  for (const {id, byteOffset, prefixSha256} of manifest.expectedCheckpoints) {
    const paints = await page.evaluate(() => globalThis.__baudProbe.paints);
    await deliver(page, home, trace.subarray(start, byteOffset), byteOffset);
    await waitForCondition(
      () => page.evaluate((previous) => globalThis.__baudProbe.paints > previous, paints),
      5000,
      'No renderer event for ' + id
    );
    const state = await snapshot(page);
    const delivered = Buffer.from(state.writes.map((sample) => sample.data).join(''));
    if (digest(delivered) !== prefixSha256) throw new Error('Delivery mismatch at ' + id);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    );
    const {hash, delayed} = await capturePicture(page, id);
    samples.push({
      id,
      state,
      delayed,
      picture: hash,
      signature: fingerprint(state, hash),
      requested: [start, byteOffset],
      contexts: await liveContexts(page)
    });
    start = byteOffset;
  }
  try {
    verify(samples);
  } catch (error) {
    await writeFile(path.join(destination, 'difference.json'), JSON.stringify(samples));
    throw error;
  }
  return samples;
}

function verify(samples: {id: string; signature: ReturnType<typeof fingerprint>}[]) {
  for (const {id, signature} of samples) {
    const expected = baseline.find((sample) => sample.id === id);
    if (!expected) throw new Error('Missing baseline for ' + id);
    const difference = mismatch(expected.signature, signature);
    if (difference.cells || difference.picture) throw new Error(id + ' mismatch ' + JSON.stringify(difference));
  }
}

async function metadata(app: ElectronApplication) {
  return app.evaluate(({app: electron}) => ({
    versions: process.versions,
    memory: electron.getAppMetrics().map((item) => item.memory.workingSetSize)
  }));
}
async function soak(page: Page, home: string, app: ElectronApplication) {
  const start = performance.now();
  const runs = [];
  do {
    await page.evaluate(() => {
      const state = globalThis.__baudProbe;
      state.term.reset();
      state.writes.length = 0;
      state.frames.length = 0;
    });
    const samples = await replay(page, home);
    const final = samples.at(-1)?.state;
    if (
      !final ||
      !final.lines
        .map((line) => line.text)
        .join('')
        .includes(manifest.finalSentinel)
    )
      throw new Error('Missing final sentinel');
    const elapsed = performance.now() - start;
    const metrics = await metadata(app);
    runs.push({
      elapsed,
      lag: final.writes.map((sample) => sample.lag),
      frames: final.frames,
      memory: metrics.memory,
      delayed: samples.filter((sample) => sample.delayed).map((sample) => sample.id),
      pictures: samples.map((sample) => sample.picture)
    });
    if (runs.length % 10 === 0) console.log('Soak', runs.length, elapsed);
  } while (performance.now() - start < 600_000);
  await writeFile(path.join(destination, 'soak.json'), JSON.stringify(runs));
}

async function recovery(app: ElectronApplication, page: Page, home: string, mode: string) {
  const restore = await hide(page, app, mode);
  await deliver(page, home, trace, trace.length);
  const before = await snapshot(page);
  const contexts = await liveContexts(page);
  const start = performance.now();
  await restore();
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  const after = await snapshot(page);
  const latency = performance.now() - start;
  const picture = await page.locator('.term_active .xterm-screen').first().screenshot({timeout: 5000});
  const report = {
    mode,
    contexts,
    restoredContexts: await liveContexts(page),
    before,
    after,
    latency,
    picture: digest(picture),
    environment: await metadata(app)
  };
  await writeFile(path.join(destination, mode + '.json'), JSON.stringify(report));
  if (
    !after.lines
      .map((line) => line.text)
      .join('')
      .includes(manifest.finalSentinel)
  )
    throw new Error('Stale restore');
  console.log(mode, latency, after.cursor);
}

const {app, profile} = await setup();
try {
  const page = await app.firstWindow();
  page.on('pageerror', (error) => console.error(error.message));
  await prepare(page, profile.tempHome);
  const mode = process.argv[3];
  if (mode === 'loss') {
    await exerciseLoss(page, destination);
  } else if (mode && mode !== '--soak' && mode !== 'trace') {
    await recovery(app, page, profile.tempHome, mode);
  } else {
    if (process.argv.includes('--soak')) {
      await soak(page, profile.tempHome, app);
      await page.evaluate(() => {
        globalThis.__baudProbe.term.reset();
        globalThis.__baudProbe.writes.length = 0;
      });
    }
    const samples = await replay(page, profile.tempHome);
    const report = {
      dependencies: {xterm: xterm.version, nodePty: pty.version, electronMksnapshot: snapshotTool.version},
      environment: await metadata(app),
      fixture: manifest.rawBytes,
      samples
    };
    await writeFile(path.join(destination, 'report.json'), JSON.stringify(report, null, 2));
    console.log(samples.map(({id, state}) => [id, state.buffer, state.cursor, state.lines.map((line) => line.text)]));
  }
} finally {
  await app.close();
  await profile.cleanup();
}
