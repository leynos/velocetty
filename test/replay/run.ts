/**
 * @file Run the pinned CC0 trace through the real Electron PTY. See docs/baud-to-the-bone-baseline.md.
 * The fast lane drives pty.ts and probe.ts through visible checkpoints. Manual runs
 * use recovery.ts or soak.ts for longer investigations.
 */
import {digest} from './digest';
import {writeFinalNegativeControls} from './fault-controls';
import {corruptCell, snapshot} from './probe';
import {picture, paint, sampleDelivery} from './presentation';
import type {RecoveryMode} from './surfaces';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {metadata, verifyVisualEnvironment} from './metrics';
import type {ElectronApplication, Page} from 'playwright';
import {checkpointPictures, verifiedVisiblePass} from './visible-verdict';
import {verify, assertFinalSentinel} from './compare';
import baseline from './baseline.json';
import xterm from '../../node_modules/xterm/package.json';
import pty from '../../app/node_modules/node-pty/package.json';
import snapshotTool from '../../node_modules/electron-mksnapshot/package.json';
import {writeCheckpoint} from './checkpoint-delivery';
import {electronCheckpointReader, paintAndReadCheckpointFrame, readCheckpointState} from './checkpoint-read';
import {recovery} from './recovery';
import {resetProbe} from './probe';
import {deliverSchedule, prepare} from './pty';
import manifest from './fixtures/synthetic-v1/manifest.json';

import {repeatSoak, soakCycle} from './soak';
import {buildVisibleReport, type replayEvidence} from './run-evidence';

import type {_electron} from 'playwright';
import type {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import type {PtyFiles} from './pty-files';

export type RunOptions = {
  soakDurationMs: number;
  createEvidence: typeof replayEvidence;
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

type SetupOptions = Pick<
  RunOptions,
  'launchApp' | 'executablePath' | 'entry' | 'locale' | 'fontConfigPath' | 'createProfile'
>;

// Only suppress secondary failures when a primary error is already being propagated.
async function afterFailure(step: 'write report' | 'close Electron' | 'remove profile', command: () => Promise<void>) {
  try {
    await command();
  } catch {
    console.warn('Secondary replay failure', {step});
  }
}

async function setup({launchApp, executablePath, entry, locale, fontConfigPath, createProfile}: SetupOptions) {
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
    await afterFailure('remove profile', () => profile.cleanup());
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
  const pictures = checkpointPictures(state, {id, prefixSha256}, baseline);
  return paintAndReadCheckpointFrame(page, state, pictures, electronCheckpointReader);
}

type Checkpoint = (typeof manifest.expectedCheckpoints)[number];
type Evidence = ReturnType<typeof replayEvidence>;

async function deliverAndRead(session: Session, evidence: Evidence, start: number, point: Checkpoint) {
  const {id, byteOffset} = point;
  await evidence.checkpoint({id, stage: 'delivery'});
  const delivery = await deliverCheckpoint(session, start, byteOffset);
  const state = await readCheckpointState(session.page, electronCheckpointReader);
  await evidence.checkpoint({id, stage: 'capture', delivery, state});
  return {delivery, state};
}

async function measureCheckpoint(page: Page, point: Checkpoint, input: Awaited<ReturnType<typeof deliverAndRead>>) {
  const {delivery, state} = input;
  const {frame, signature, contexts} = await compareCheckpoint(page, state, point);
  const sample = {
    id: point.id,
    state,
    ...delivery,
    signature,
    contexts,
    attempts: frame.attempts,
    delayed: frame.delayed,
    picture: frame.picture
  };
  return {sample, frame};
}

async function captureAndRetainPass(session: Session, evidence: Evidence) {
  await paint(session.page);
  let start = 0;
  const samples = [];
  for (const point of manifest.expectedCheckpoints) {
    const input = await deliverAndRead(session, evidence, start, point);
    const {sample, frame} = await measureCheckpoint(session.page, point, input);
    samples.push(sample);
    await evidence.sample(point.id, frame, samples);
    start = point.byteOffset;
  }
  return samples;
}

async function runSoak({session, options, evidence}: Pass) {
  const {page, app, rendererUtilsPath} = session;
  await evidence.startSoak();
  const cycle = soakCycle({
    reset: () => resetProbe(page),
    capture: () => captureAndRetainPass(session, evidence),
    verify: (samples) => verify(samples, baseline),
    sentinel: (last) => assertFinalSentinel(last.state, manifest.finalSentinel),
    measure: async (samples, last, elapsed) => {
      const metrics = await metadata(app, rendererUtilsPath);
      return {
        elapsed,
        lag: last.state.writes.map((sample) => sample.lag),
        frames: last.state.frames,
        memory: metrics.memory,
        delayed: samples.filter((sample) => sample.delayed).map((sample) => sample.id),
        pictures: samples.map((sample) => sample.picture)
      };
    }
  });
  await repeatSoak(session.now, options.soakDurationMs, cycle, evidence.soak);
}

async function readVisualEnvironment({page, app, rendererUtilsPath}: Session) {
  const {display, viewport, angle} = await metadata(app, rendererUtilsPath);
  const scale = await page.evaluate(() => devicePixelRatio);
  return {display: {...display.size, scaleFactor: display.scaleFactor}, viewport, angle, scale};
}

async function retainAndVerifyEnvironment(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const environment = await readVisualEnvironment(session);
  const fonts = await mountMeasureAndRemoveFontSample(session.page);
  const visual = {...environment, fonts};
  await evidence.visualEnvironment(visual);
  verifyVisualEnvironment(visual);
  return fonts;
}

async function captureAndVerifyVisiblePass(session: Session, evidence: ReturnType<typeof replayEvidence>) {
  const samples = await verifiedVisiblePass(() => captureAndRetainPass(session, evidence), baseline);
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
    await afterFailure('write report', () => evidence.failure(options.mode, manifest.rawBytes, error));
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
  const controls = await writeFinalNegativeControls({
    snapshot: () => snapshot(session.page),
    picture: () => picture(session.page),
    corruptCell: () => corruptCell(session.page),
    paint: () => paint(session.page)
  });
  await evidence.visibleReport(buildVisibleReport(report, fonts, controls));
  options.observe.visible(report.samples);
}

const replayPasses = {
  async visible(pass: Pass) {
    await finishVisible(pass, await prepareVisible(pass));
  },
  async soak(pass: Pass) {
    const fonts = await prepareVisible(pass);
    await runSoak(pass);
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
  const evidence = options.createEvidence(destination);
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
    await afterFailure('write report', () => evidence.failure(mode, manifest.rawBytes, error));
    await afterFailure('close Electron', () => app.close());
    await afterFailure('remove profile', () => profile.cleanup());
    throw error;
  }
  await app.close().finally(() => profile.cleanup());
}

if (import.meta.main) {
  const {replayOptions} = await import('./cli');
  await runReplay(replayOptions());
}
