/** @file Deliver, capture and retain each calibrated visible checkpoint. */
import {verifyDeliveredCheckpoint, checkpointPictures, verifiedVisiblePass} from './visible-verdict';
import {writeCheckpoint} from './checkpoint-delivery';
import {paintAndReadCheckpointFrame, readCheckpointState} from './checkpoint-read';
import type {Pass, Session} from './replay-passes';
import type {replayEvidence} from './run-evidence';
import type {VisiblePorts} from './visible-ports';

type Evidence = ReturnType<typeof replayEvidence>;
type Checkpoint = VisiblePorts['references']['fixture']['expectedCheckpoints'][number];

function deliverCheckpoint({page, home, trace, now, ptyFiles, visible}: Session, start: number, byteOffset: number) {
  return writeCheckpoint(
    page,
    () => visible.commands.deliver(page, home, trace, {start, end: byteOffset, io: ptyFiles}),
    visible.commands.sampleDelivery,
    now
  );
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

async function deliverAndRead(session: Session, evidence: Evidence, start: number, point: Checkpoint) {
  const {id, byteOffset} = point;
  await evidence.checkpoint({id, stage: 'delivery'});
  const delivery = await deliverCheckpoint(session, start, byteOffset);
  const state = await readCheckpointState(session.page, session.visible.reader);
  await evidence.checkpoint({id, stage: 'capture', delivery, state});
  return {delivery, state};
}

async function measureCheckpoint(
  session: Session,
  point: Checkpoint,
  input: Awaited<ReturnType<typeof deliverAndRead>>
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

/** Example: captureAndRetainPass(session, evidence) stores each checkpoint before the next write. */
export async function captureAndRetainPass(session: Session, evidence: Evidence) {
  await session.visible.commands.paint(session.page);
  let start = 0;
  const samples = [];
  for (const point of session.visible.references.fixture.expectedCheckpoints) {
    const input = await deliverAndRead(session, evidence, start, point);
    const {sample, frame} = await measureCheckpoint(session, point, input);
    samples.push(sample);
    await evidence.sample(point.id, frame, samples);
    start = point.byteOffset;
  }
  return samples;
}

export async function captureAndVerifyVisiblePass({session, evidence}: Pass) {
  const samples = await verifiedVisiblePass(
    () => captureAndRetainPass(session, evidence),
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
