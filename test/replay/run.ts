/** @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md. */
import {captureFrame, digest, negativeControls, paint, sampleDelivery} from './presentation';
import {metadata, platformFonts} from './metrics';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {assertFrame, fingerprint, ReplayMismatch} from './compare';
import baseline from './baseline.json';
import xterm from '../../node_modules/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {liveContexts} from './contexts';
import {recovery} from './recovery';
import {snapshot} from './probe';
import {deliverSchedule, prepare} from './pty';
import manifest from './fixtures/synthetic-v1/manifest.json';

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
        webGLRenderer: true,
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

async function replay(page: Page, home: string) {
  await paint(page);
  let start = 0;
  const samples = [];
  for (const {id, byteOffset, prefixSha256} of manifest.expectedCheckpoints) {
    const delivery = await sampleDelivery(page, deliverSchedule(page, home, trace, {start, end: byteOffset}));
    const state = await snapshot(page);
    const delivered = Buffer.from(state.writes.map((sample) => sample.data).join(''));
    if (digest(delivered) !== prefixSha256) throw new Error(`Delivery mismatch at ${id}`);
    const expected = baseline.find((entry) => entry.id === id);
    if (!expected) throw new Error(`Missing baseline for ${id}`);
    const frame = await captureFrame(page, destination, id, expected.signature.picture);
    const signature = fingerprint(state, frame.picture);
    samples.push({id, state, ...delivery, ...frame, signature, contexts: await liveContexts(page)});
    start = byteOffset;
  }
  await writeFile(path.join(destination, 'samples.json'), JSON.stringify(samples));
  verify(samples);
  return samples;
}

function verify(samples: {id: string; signature: ReturnType<typeof fingerprint>}[]) {
  for (const {id, signature} of samples) {
    const expected = baseline.find((sample) => sample.id === id);
    if (!expected) throw new Error(`Missing baseline for ${id}`);
    // With timed chunks, 5.3 can paint the cursor before DECTCEM hides it.
    // Both calibrated images are recorded, and no other pixel drift is allowed.
    const reference =
      expected.hiddenCursorPicture === signature.picture
        ? {...expected.signature, picture: expected.hiddenCursorPicture}
        : expected.signature;
    assertFrame(id, reference, signature);
  }
}

async function soak(page: Page, home: string, app: ElectronApplication) {
  const start = performance.now();
  const runs = [];
  await writeFile(path.join(destination, 'soak.json'), '[]');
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
    await writeFile(path.join(destination, 'soak.json'), JSON.stringify(runs));
    if (runs.length % 10 === 0) console.log('Soak', runs.length, elapsed);
  } while (performance.now() - start < 600_000);
}

const {app, profile} = await setup();
try {
  const page = await app.firstWindow();
  const mode = process.argv[3];
  await prepare(page, profile.tempHome, mode && mode !== '--soak' ? null : manifest.geometry);
  if (mode && mode !== '--soak') {
    await recovery({app, page, home: profile.tempHome, mode, trace, destination});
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
      platformFonts: await platformFonts(page),
      controls: await negativeControls(page),
      fixture: manifest.rawBytes,
      samples
    };
    await writeFile(path.join(destination, 'report.json'), JSON.stringify(report, null, 2));
    console.log(samples.map(({id, state}) => [id, state.buffer, state.cursor, state.lines.map((line) => line.text)]));
  }
} catch (error) {
  const message = error instanceof Error ? error.message.slice(0, 1000) : 'Unknown replay failure';
  const failure = {
    message,
    mode: process.argv[3] ?? 'short',
    fixture: manifest.rawBytes,
    mismatch: error instanceof ReplayMismatch ? error : undefined
  };
  await writeFile(path.join(destination, 'failure.json'), JSON.stringify(failure, null, 2));
  throw error;
} finally {
  await app.close();
  await profile.cleanup();
}
