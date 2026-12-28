/** @file Read calibrated checkpoints and assemble the visible replay report. */
import {writeFinalNegativeControls} from './fault-controls';
import {corruptCell, snapshot} from './probe';
import {picture, paint, sampleDelivery} from './presentation';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {metadata, verifyVisualEnvironment} from './metrics';
import type {Page} from 'playwright';
import type {Session, Pass} from './replay-passes';
import baseline from './baseline.json';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {verifyDeliveredCheckpoint, checkpointPictures, verifiedVisiblePass} from './visible-verdict';
import {deliverSchedule} from './pty';
import {buildVisibleReport, type replayEvidence} from './run-evidence';
import {writeCheckpoint} from './checkpoint-delivery';
import {electronCheckpointReader, paintAndReadCheckpointFrame, readCheckpointState} from './checkpoint-read';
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
  verifyDeliveredCheckpoint(state, {id, prefixSha256});
  const pictures = checkpointPictures(id, baseline);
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

export async function captureAndRetainPass(session: Session, evidence: Evidence) {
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

async function readVisualEnvironment({page, app, rendererUtilsPath, lang}: Session) {
  const {display, viewport, angle} = await metadata(app, {rendererUtilsPath, lang});
  const scale = await page.evaluate(() => devicePixelRatio);
  return {display: {...display.size, scaleFactor: display.scaleFactor}, viewport, angle, scale};
}

export async function retainAndVerifyEnvironment(session: Session, evidence: ReturnType<typeof replayEvidence>) {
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
    dependencies: session.dependencies,
    fixture: manifest.rawBytes
  };
}

export async function finishVisible(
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
