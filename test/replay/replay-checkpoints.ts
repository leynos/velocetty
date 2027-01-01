/**
 * @file Deliver the calibrated byte ranges for visible replay and soak runs.
 * Preserve delivery screenshots and terminal measurements before enforcing the verdict.
 */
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
type MeasuredCheckpointDelivery = Omit<CheckpointDelivery, 'schedule'> & {
  schedule: CheckpointDelivery['schedule'] & {shellLocale: Awaited<ReturnType<typeof readCheckpointLocale>>};
};

type CheckpointDeliverySession = Readonly<{
  page: Session['page'];
  home: string;
  trace: Buffer;
  now: () => number;
  ptyFiles: Session['ptyFiles'];
  visible: Readonly<{
    commands: Pick<VisiblePorts['commands'], 'deliver' | 'sampleDelivery'>;
  }>;
}>;
type CheckpointMeasurementPorts = Readonly<{
  baseline: VisiblePorts['references']['baseline'];
  reader: Pick<VisiblePorts['reader'], 'paintAndCaptureFrame' | 'contexts'>;
}>;

/** Example: deliverCheckpoint(session, 0, point) samples screenshots during writing and returns the filmstrip and writer timing. */
export async function deliverCheckpoint(
  {page, home, trace, now, ptyFiles, visible}: CheckpointDeliverySession,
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
  return delivery;
}

export function readCheckpoint({page, visible}: Session) {
  return readCheckpointState(page, visible.reader);
}

/** Example: readCheckpointLocale(session) reads the PTY locale through the query port after delivery. */
export function readCheckpointLocale({home, ptyFiles, visible}: Session) {
  return visible.reader.readLocale(home, ptyFiles);
}

/** Example: verifyCheckpointDelivery(state, point) throws before a mismatched checkpoint can paint. */
export function verifyCheckpointDelivery(state: CheckpointState, point: Checkpoint) {
  verifyDeliveredCheckpoint(state, point);
}

export type CheckpointPassSteps = Readonly<{
  deliverCheckpoint: typeof deliverCheckpoint;
  readCheckpoint: typeof readCheckpoint;
  readLocale: typeof readCheckpointLocale;
  verifyCheckpointDelivery: typeof verifyCheckpointDelivery;
  paintAndMeasureCheckpoint: typeof paintAndMeasureCheckpoint;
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
  const shellLocale = await steps.readLocale(session);
  const measuredDelivery = {...delivery, schedule: {...delivery.schedule, shellLocale}};
  const state = await steps.readCheckpoint(session);
  await evidence.checkpoint({id, stage: 'capture', delivery: measuredDelivery, state});
  return {delivery: measuredDelivery, state};
}

/** Example: paintAndMeasureCheckpoint(page, point, input, ports) paints and measures one verified checkpoint. */
export async function paintAndMeasureCheckpoint(
  page: Session['page'],
  point: Checkpoint,
  input: {delivery: MeasuredCheckpointDelivery; state: CheckpointState},
  ports: CheckpointMeasurementPorts
) {
  const {delivery, state} = input;
  const pictures = checkpointPictures(point.id, ports.baseline);
  const {frame, signature, contexts} = await paintAndReadCheckpointFrame(page, state, pictures, ports.reader);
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

export const checkpointPassSteps: CheckpointPassSteps = {
  deliverCheckpoint,
  readCheckpoint,
  readLocale: readCheckpointLocale,
  verifyCheckpointDelivery,
  paintAndMeasureCheckpoint
};

/** Example: deliverAndRetainPass(session, evidence) stores each checkpoint before the next write. */
export async function deliverAndRetainPass(session: Session, evidence: Evidence, steps: CheckpointPassSteps) {
  await session.visible.commands.paint(session.page);
  let start = 0;
  const samples = [];
  for (const point of session.visible.references.fixture.expectedCheckpoints) {
    const input = await deliverAndRead({session, evidence, start, point, steps});
    steps.verifyCheckpointDelivery(input.state, point);
    const {sample, frame} = await steps.paintAndMeasureCheckpoint(session.page, point, input, {
      baseline: session.visible.references.baseline,
      reader: {
        paintAndCaptureFrame: session.visible.reader.paintAndCaptureFrame,
        contexts: session.visible.reader.contexts
      }
    });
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
