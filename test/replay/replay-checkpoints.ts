/** @file Deliver, capture and retain each calibrated visible checkpoint. */
import {verifyDeliveredCheckpoint, checkpointPictures, verifiedVisiblePass} from './visible-verdict';
import {assertPacing} from './protocol';
import {previousDeadline} from './schedule';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {writeCheckpoint} from './checkpoint-delivery';
import {paintAndReadCheckpointFrame, readCheckpointState} from './checkpoint-read';
import type {Pass, Session} from './replay-passes';
import type {replayEvidence} from './run-evidence';
import type {VisiblePorts} from './visible-ports';

type Evidence = ReturnType<typeof replayEvidence>;
export type Checkpoint = VisiblePorts['references']['fixture']['expectedCheckpoints'][number];
export type CheckpointDelivery = Awaited<ReturnType<typeof deliverCheckpoint>>;
export type CheckpointState = Awaited<ReturnType<typeof readCheckpoint>>;

export async function deliverCheckpoint(
  {page, home, trace, now, ptyFiles, visible}: Session,
  start: number,
  point: Checkpoint
) {
  const delivery = await writeCheckpoint(
    page,
    () => visible.commands.deliver(page, home, trace, {start, end: point.byteOffset, io: ptyFiles}),
    visible.commands.sampleDelivery,
    now
  );
  assertPacing(delivery.schedule.emitted, previousDeadline(manifest.chunks, start));
  return {
    ...delivery,
    schedule: {
      ...delivery.schedule,
      shellLocale: await visible.commands.readLocale(home, ptyFiles)
    }
  };
}

export function readCheckpoint({page, visible}: Session) {
  return readCheckpointState(page, visible.reader);
}

function compareCheckpoint(
  {page, visible}: Session,
  state: Awaited<ReturnType<typeof visible.reader.snapshot>>,
  point: Checkpoint
) {
  verifyDeliveredCheckpoint(state, point);
  const pictures = checkpointPictures(point.id, visible.references.baseline);
  return paintAndReadCheckpointFrame(page, state, pictures, visible.reader);
}

export type CheckpointPassSteps = Readonly<{
  deliverCheckpoint: typeof deliverCheckpoint;
  readCheckpoint: typeof readCheckpoint;
  measureCheckpoint: typeof measureCheckpoint;
}>;

async function deliverAndRead({
  session,
  evidence,
  start,
  point,
  steps
}: Readonly<{
  session: Session;
  evidence: Evidence;
  start: number;
  point: Checkpoint;
  steps: CheckpointPassSteps;
}>) {
  const {id} = point;
  await evidence.checkpoint({id, stage: 'delivery'});
  const delivery = await steps.deliverCheckpoint(session, start, point);
  const state = await steps.readCheckpoint(session);
  await evidence.checkpoint({id, stage: 'capture', delivery, state});
  return {delivery, state};
}

export async function measureCheckpoint(
  session: Session,
  point: Checkpoint,
  input: {delivery: CheckpointDelivery; state: CheckpointState}
) {
  const {delivery, state} = input;
  const {frame, signature, contexts} = await compareCheckpoint(session, state, point);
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

export const checkpointPassSteps: CheckpointPassSteps = {deliverCheckpoint, readCheckpoint, measureCheckpoint};

/** Example: deliverAndRetainPass(session, evidence) stores each checkpoint before the next write. */
export async function deliverAndRetainPass(session: Session, evidence: Evidence, steps: CheckpointPassSteps) {
  await session.visible.commands.paint(session.page);
  let start = 0;
  const samples = [];
  for (const point of session.visible.references.fixture.expectedCheckpoints) {
    const input = await deliverAndRead({session, evidence, start, point, steps});
    const {sample, frame} = await steps.measureCheckpoint(session, point, input);
    samples.push(sample);
    await evidence.sample(point.id, frame, samples);
    start = point.byteOffset;
  }
  return samples;
}

export async function captureAndVerifyVisiblePass({session, evidence}: Pass) {
  const samples = await verifiedVisiblePass(
    () => deliverAndRetainPass(session, evidence, session.soak),
    session.visible.references.baseline
  );
  const environment = await session.visible.reader.metadata(session.app, {
    rendererUtilsPath: session.rendererUtilsPath,
    lang: session.lang
  });
  return {
    samples,
    environment,
    dependencies: session.dependencies,
    fixture: session.visible.references.fixture.rawBytes
  };
}
