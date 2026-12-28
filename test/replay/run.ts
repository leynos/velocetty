/**
 * @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md.
 * The fast lane drives pty.ts and probe.ts through visible checkpoints. Manual runs
 * use recovery.ts or soak.ts for longer investigations.
 */
import {digest, writeFinalNegativeControls, paint, sampleDelivery} from './presentation';
import type {RecoveryMode} from './surfaces';
import {mountAndRemoveFontSample} from './font-sample';
import {metadata, verifyVisualEnvironment} from './metrics';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {verify, assertDeliveredPrefix, assertFinalSentinel} from './compare';
import baseline from './baseline.json';
import xterm from '../../node_modules/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {writeCheckpoint} from './checkpoint-delivery';
import {electronCheckpointReader, readCheckpointFrame, readCheckpointState} from './checkpoint-read';
import {recovery} from './recovery';
import {resetProbe} from './probe';
import {deliverSchedule, prepare} from './pty';
import {localPtyFiles, type PtyFiles} from './pty-files';
import manifest from './fixtures/synthetic-v1/manifest.json';

import {repeatSoak} from './soak';
import {buildVisibleReport, replayEvidence} from './run-evidence';

type RunOptions = {
  destination: string;
  mode?: RecoveryMode | '--soak' | undefined;
  executablePath: string;
  entry: string;
  locale: string;
  fontConfigPath: string;
  rendererUtilsPath: string;
  ptyFiles: PtyFiles;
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
  rendererUtilsPath: string;
  ptyFiles: PtyFiles;
};

async function setup({launchApp, executablePath, entry, locale, fontConfigPath, createProfile}: RunOptions) {
  const profile = await createProfile();
  try {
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
        FONTCONFIG_FILE: fontConfigPath,
        LANG: locale,
        LC_ALL: locale,
        LC_CTYPE: locale,
        RUN_E2E: '1'
      }
    });
    return {app, profile};
  } catch (error) {
    await profile.cleanup();
    throw error;
  }
}

// Persist each completed checkpoint before driving the next PTY write. A
// later writer failure must not discard the frames already observed.
function deliverCheckpoint({page, home, trace, now, ptyFiles}: Session, start: number, byteOffset: number) {
  return writeCheckpoint(
    page,
    () => deliverSchedule(page, home, trace, {start, end: byteOffset, io: ptyFiles}),
    sampleDelivery,
    now
  );
}

function compareCheckpoint(
  page: Page,
  state: Awaited<ReturnType<typeof electronCheckpointReader.snapshot>>,
  {id, prefixSha256}: {id: string; prefixSha256: string}
) {
  assertDeliveredPrefix(state, prefixSha256, id);
  const expected = baseline.find((entry) => entry.id === id);
  if (!expected) throw new Error(`Missing baseline for ${id}`);
  return readCheckpointFrame(
    page,
    state,
    [expected.signature.picture, ...(expected.hiddenCursorPicture ? [expected.hiddenCursorPicture] : [])],
    electronCheckpointReader
  );
}

async function captureAndRetainPass(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const {page} = session;
  await paint(page);
  let start = 0;
  const samples = [];
  for (const {id, byteOffset, prefixSha256} of manifest.expectedCheckpoints) {
    await evidence.checkpoint({id, stage: 'delivery'});
    const delivery = await deliverCheckpoint(session, start, byteOffset);
    const state = await readCheckpointState(page, electronCheckpointReader);
    await evidence.checkpoint({id, stage: 'capture', delivery, state});
    const {frame, signature, contexts} = await compareCheckpoint(page, state, {id, prefixSha256});
    samples.push({id, state, ...delivery, signature, contexts, delayed: frame.delayed, picture: frame.picture});
    await evidence.sample(id, frame, samples);
    start = byteOffset;
  }
  return samples;
}

async function runSoak(session: Session, now: () => number, evidence: ReturnType<typeof replayEvidence>) {
  const {page, app, rendererUtilsPath} = session;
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
      assertFinalSentinel(final, manifest.finalSentinel);
      const elapsed = elapsedMs();
      const metrics = await metadata(app, rendererUtilsPath);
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

async function retainAndVerifyEnvironment(
  {page, app, rendererUtilsPath}: Session,
  evidence: ReturnType<typeof replayEvidence>
) {
  const {display, viewport, angle} = await metadata(app, rendererUtilsPath);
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
  const environment = await metadata(session.app, session.rendererUtilsPath);
  return {
    samples,
    environment,
    dependencies: {xterm: xterm.version, nodePty: pty.version, electronMksnapshot: snapshotTool.version},
    fixture: manifest.rawBytes
  };
}

async function startReplay(options: RunOptions, evidence: ReturnType<typeof replayEvidence>) {
  try {
    const trace = await options.readFixture();
    if (digest(trace) !== manifest.rawBytes.sha256) throw new Error('Fixture hash changed');
    return {...(await setup(options)), trace};
  } catch (error) {
    await evidence.failure(options.mode, manifest.rawBytes, error);
    throw error;
  }
}

/** Example: runReplay(options) launches an isolated probe and retains the final or failed evidence. */
type Pass = {session: Session; evidence: ReturnType<typeof replayEvidence>; options: RunOptions};

async function prepareVisible({session, evidence}: Pass) {
  await prepare(session.page, session.home, manifest.geometry, session.ptyFiles);
  return retainAndVerifyEnvironment(session, evidence);
}

async function finishVisible({session, evidence, options}: Pass, fonts: Awaited<ReturnType<typeof prepareVisible>>) {
  const report = await captureAndVerifyVisiblePass(session, evidence);
  const controls = await writeFinalNegativeControls(session.page);
  await evidence.visibleReport(buildVisibleReport(report, fonts, controls));
  options.observe.visible(report.samples);
}

const replayPasses = {
  async visible(pass: Pass) {
    await finishVisible(pass, await prepareVisible(pass));
  },
  async soak(pass: Pass) {
    const fonts = await prepareVisible(pass);
    await runSoak(pass.session, pass.session.now, pass.evidence);
    await resetProbe(pass.session.page);
    await finishVisible(pass, fonts);
  },
  async recover({session}: Pass, mode: RecoveryMode): Promise<Parameters<RunOptions['observe']['recovery']>[0]> {
    await prepare(session.page, session.home, null, session.ptyFiles);
    return recovery({...session, mode});
  }
};

async function dispatchPass(pass: Pass, passes: typeof replayPasses) {
  const {mode, observe} = pass.options;
  if (!mode) return passes.visible(pass);
  if (mode === '--soak') return passes.soak(pass);
  observe.recovery(await passes.recover(pass, mode));
}

/** Example: runReplay(options) closes the app and temporary profile after the selected pass. */
export async function runReplay(options: RunOptions, passes = replayPasses) {
  const {destination, mode, now} = options;
  const evidence = replayEvidence(destination);
  await evidence.prepare();
  const {app, profile, trace} = await startReplay(options, evidence);
  try {
    const page = await app.firstWindow();
    const session = {
      app,
      page,
      home: profile.tempHome,
      trace,
      destination,
      now,
      rendererUtilsPath: options.rendererUtilsPath,
      ptyFiles: options.ptyFiles
    };
    await dispatchPass({session, evidence, options}, passes);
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
    fontConfigPath: path.resolve('test/replay/fonts.conf'),
    rendererUtilsPath: path.resolve('dist/app/utils/renderer-utils.js'),
    ptyFiles: localPtyFiles,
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
