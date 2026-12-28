/**
 * @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md.
 * The fast lane drives pty.ts and probe.ts through visible checkpoints. Manual runs
 * use recovery.ts or soak.ts for longer investigations.
 */
import {captureFrame, digest, writeFinalNegativeControls, paint, sampleDelivery} from './presentation';
import type {RecoveryMode} from './surfaces';
import {metadata, mountAndRemoveFontSample, verifyVisualEnvironment} from './metrics';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {verify, fingerprint} from './compare';
import baseline from './baseline.json';
import xterm from '../../node_modules/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {liveContexts} from './contexts';
import {recovery} from './recovery';
import {snapshot, resetProbe} from './probe';
import {deliverSchedule, prepare} from './pty';
import manifest from './fixtures/synthetic-v1/manifest.json';

import {repeatSoak} from './soak';
import {buildVisibleReport, replayEvidence} from './run-evidence';

type RunOptions = {
  destination: string;
  mode?: RecoveryMode | '--soak' | undefined;
  executablePath: string;
  entry: string;
  locale: string;
  now: () => number;
  launchApp: typeof _electron.launch;
  readFixture: () => Promise<Buffer>;
  createProfile: typeof createIsolatedE2EEnvironment;
  observe: {
    visible: (samples: Awaited<ReturnType<typeof captureAndRetainPass>>) => void;
    recovery: (report: {mode: RecoveryMode; latency: number | null; after: {cursor: unknown}}) => void;
  };
};
type Session = {
  app: ElectronApplication;
  page: Page;
  home: string;
  trace: Buffer;
  now: () => number;
  destination: string;
};

async function setup({launchApp, executablePath, entry, locale, createProfile}: RunOptions) {
  const profile = await createProfile();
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
  const app = await launchApp({
    executablePath,
    args: ['--no-sandbox', '--force-device-scale-factor=1', '--use-angle=swiftshader', entry],
    env: {
      ...profile.env,
      FONTCONFIG_FILE: path.resolve('test/replay/fonts.conf'),
      LANG: locale,
      LC_ALL: locale,
      LC_CTYPE: locale,
      RUN_E2E: '1'
    }
  }).catch(async (error: unknown) => {
    await profile.cleanup();
    throw error;
  });
  return {app, profile};
}

/** Example: captureSamples(session) records images in memory until the caller archives them. */
async function* captureSamples({page, home, trace, now}: Session, record: (value: unknown) => Promise<void>) {
  await paint(page);
  let start = 0;
  for (const {id, byteOffset, prefixSha256} of manifest.expectedCheckpoints) {
    await record({id, stage: 'delivery'});
    const delivery = await sampleDelivery(page, deliverSchedule(page, home, trace, {start, end: byteOffset}), now);
    const state = await snapshot(page);
    await record({id, stage: 'capture', delivery, state});
    const delivered = Buffer.from(state.writes.map((sample) => sample.data).join(''));
    if (digest(delivered) !== prefixSha256) throw new Error(`Delivery mismatch at ${id}`);
    const expected = baseline.find((entry) => entry.id === id);
    if (!expected) throw new Error(`Missing baseline for ${id}`);
    const frame = await captureFrame(page, [
      expected.signature.picture,
      ...(expected.hiddenCursorPicture ? [expected.hiddenCursorPicture] : [])
    ]);
    const signature = fingerprint(state, frame.picture);
    yield {id, state, ...delivery, frame, signature, contexts: await liveContexts(page)};
    start = byteOffset;
  }
}

// Persist each completed checkpoint before asking the generator for the next
// one. A later writer failure must not discard the frames already observed.
async function captureAndRetainPass(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const samples = [];
  for await (const {frame, ...sample} of captureSamples(session, evidence.checkpoint)) {
    samples.push({...sample, delayed: frame.delayed, picture: frame.picture});
    await evidence.sample(sample.id, frame, samples);
  }
  return samples;
}

async function runSoak(session: Session, now: () => number, evidence: ReturnType<typeof replayEvidence>) {
  const {page, app} = session;
  await evidence.startSoak();
  let hasCompletedCycle = false;
  await repeatSoak(
    now,
    600_000,
    async (elapsedMs) => {
      // installProbe already reset the terminal before the first cycle.
      if (hasCompletedCycle) await resetProbe(page);
      const samples = await captureAndRetainPass(session, evidence);
      verify(samples, baseline);
      hasCompletedCycle = true;
      const final = samples.at(-1)?.state;
      if (
        !final ||
        !final.lines
          .map((line) => line.text)
          .join('')
          .includes(manifest.finalSentinel)
      )
        throw new Error('Missing final sentinel');
      const elapsed = elapsedMs();
      const metrics = await metadata(app);
      return {
        elapsed,
        lag: final.writes.map((sample) => sample.lag),
        frames: final.frames,
        memory: metrics.memory,
        delayed: samples.filter((sample) => sample.delayed).map((sample) => sample.id),
        pictures: samples.map((sample) => sample.picture)
      };
    },
    evidence.soak
  );
}

async function retainAndVerifyEnvironment({page, app}: Session, evidence: ReturnType<typeof replayEvidence>) {
  const {display, viewport, angle} = await metadata(app);
  const fonts = await mountAndRemoveFontSample(page);
  const scale = await page.evaluate(() => devicePixelRatio);
  const visual = {display: {...display.size, scaleFactor: display.scaleFactor}, viewport, angle, scale, fonts};
  await evidence.visualEnvironment(visual);
  verifyVisualEnvironment(visual);
  return fonts;
}

async function captureAndVerifyVisiblePass(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const samples = await captureAndRetainPass(session, evidence);
  verify(samples, baseline);
  const environment = await metadata(session.app);
  return {
    samples,
    environment,
    dependencies: {xterm: xterm.version, nodePty: pty.version, electronMksnapshot: snapshotTool.version},
    fixture: manifest.rawBytes
  };
}

/** Example: runReplay(options) launches an isolated probe and retains the final or failed evidence. */
export async function runReplay(options: RunOptions) {
  const {destination, mode, now} = options;
  const trace = await options.readFixture();
  if (digest(trace) !== manifest.rawBytes.sha256) throw new Error('Fixture hash changed');
  const evidence = replayEvidence(destination);
  await evidence.prepare();
  const {app, profile} = await setup(options);
  try {
    const page = await app.firstWindow();
    const session = {app, page, home: profile.tempHome, trace, destination, now};
    if (mode && mode !== '--soak') {
      await prepare(page, session.home, null);
      const report = await recovery({...session, mode});
      options.observe.recovery(report);
      return;
    }
    await prepare(page, session.home, manifest.geometry);
    const platformFonts = await retainAndVerifyEnvironment(session, evidence);
    if (mode === '--soak') {
      await runSoak(session, now, evidence);
      await resetProbe(page);
    }
    const report = await captureAndVerifyVisiblePass(session, evidence);
    const controls = await writeFinalNegativeControls(page);
    await evidence.visibleReport(buildVisibleReport(report, platformFonts, controls));
    options.observe.visible(report.samples);
  } catch (error) {
    await evidence.failure(mode, manifest.rawBytes, error);
    throw error;
  } finally {
    await app.close().finally(() => profile.cleanup());
  }
}

if (import.meta.main) {
  const destination = process.argv[2];
  if (!destination) throw new Error('Pass a scratch evidence directory');
  const mode = process.argv.at(3);
  if (mode !== undefined && mode !== '--soak' && mode !== 'hidden' && mode !== 'minimized' && mode !== 'over-pool') {
    throw new Error('Unknown replay mode');
  }
  await runReplay({
    destination,
    mode,
    executablePath: path.resolve('node_modules/electron/dist/electron'),
    entry: 'dist/app/e2e-entry.mjs',
    locale: 'C.UTF-8',
    now: () => performance.now(),
    launchApp: (options) => _electron.launch(options),
    readFixture: () => readFile(new URL('fixtures/synthetic-v1/trace.bin', import.meta.url)),
    createProfile: createIsolatedE2EEnvironment,
    observe: {
      visible: (samples) =>
        console.log(
          samples.map(({id, state}) => [id, state.buffer, state.cursor, state.lines.map((line) => line.text)])
        ),
      recovery: (report) => console.log(report.mode, report.latency, report.after.cursor)
    }
  });
}
