/** @file Drive visible, repeated and recovery passes against a running Electron session. */
import {afterFailure} from './replay-profile';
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

import type {PtyFiles} from './pty-files';
export type Observers = {
  visible: (samples: Awaited<ReturnType<typeof captureAndRetainPass>>) => void;
  recovery: (report: {mode: RecoveryMode; latency: number | null; after: {cursor: unknown}}) => void;
};
export type Session = {
  app: ElectronApplication;
  page: Page;
  home: string;
  trace: Buffer;
  now: () => number;
  destination: string;
  rendererUtilsPath: string;
  lang: string;
  ptyFiles: PtyFiles;
};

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

async function runSoak({session, soakDurationMs, evidence}: Pass) {
  const {page, app, rendererUtilsPath, lang} = session;
  await evidence.startSoak();
  const cycle = soakCycle({
    reset: () => resetProbe(page),
    capture: () => captureAndRetainPass(session, evidence),
    verify: (samples) => verify(samples, baseline),
    sentinel: (last) => assertFinalSentinel(last.state, manifest.finalSentinel),
    measure: async (samples, last, elapsed) => {
      const metrics = await metadata(app, {rendererUtilsPath, lang});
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
  await repeatSoak(session.now, soakDurationMs, cycle, evidence.soak);
}

async function readVisualEnvironment({page, app, rendererUtilsPath, lang}: Session) {
  const {display, viewport, angle} = await metadata(app, {rendererUtilsPath, lang});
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
  const environment = await metadata(session.app, {rendererUtilsPath: session.rendererUtilsPath, lang: session.lang});
  return {
    samples,
    environment,
    dependencies: {xterm: xterm.version, nodePty: pty.version, electronMksnapshot: snapshotTool.version},
    fixture: manifest.rawBytes
  };
}

type Pass = {session: Session; evidence: Evidence; soakDurationMs: number; onVisible: Observers['visible']};
async function withProbe<T>(session: Session, size: typeof manifest.geometry | null, work: () => Promise<T>) {
  const uninstall = await prepare(session.page, session.home, size, session.ptyFiles);
  let value: T;
  try {
    value = await work();
  } catch (error) {
    await afterFailure('uninstall probe', uninstall);
    throw error;
  }
  await uninstall();
  return value;
}

async function finishVisible(
  {session, evidence, onVisible}: Pass,
  fonts: Awaited<ReturnType<typeof retainAndVerifyEnvironment>>
) {
  const report = await captureAndVerifyVisiblePass(session, evidence);
  const controls = await writeFinalNegativeControls({
    snapshot: () => snapshot(session.page),
    picture: () => picture(session.page),
    corruptCell: () => corruptCell(session.page),
    paint: () => paint(session.page)
  });
  await evidence.visibleReport(buildVisibleReport(report, fonts, controls));
  onVisible(report.samples);
}

async function runVisible(pass: Pass, soak: boolean) {
  return withProbe(pass.session, manifest.geometry, async () => {
    const fonts = await retainAndVerifyEnvironment(pass.session, pass.evidence);
    if (soak) {
      await runSoak(pass);
      await resetProbe(pass.session.page);
    }
    await finishVisible(pass, fonts);
  });
}

export const replayPasses = {
  visible: (pass: Pass) => runVisible(pass, false),
  soak: (pass: Pass) => runVisible(pass, true),
  recover({session}: Pass, mode: RecoveryMode): Promise<Parameters<Observers['recovery']>[0]> {
    return withProbe(session, null, () => recovery({...session, mode}));
  }
};

/** Example: a hidden replay reports its recovery once the observation has finished. */
export async function dispatchPass(
  pass: Pass,
  passes: typeof replayPasses,
  mode: RecoveryMode | '--soak' | undefined,
  onRecovery: Observers['recovery']
) {
  if (!mode) return passes.visible(pass);
  if (mode === '--soak') return passes.soak(pass);
  onRecovery(await passes.recover(pass, mode));
}
