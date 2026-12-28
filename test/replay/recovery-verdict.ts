/**
 * @file Enforce the delivery digest, terminal state and one-context budget after retaining evidence.
 * The recovery driver invokes this policy after writing the report so a failed verdict leaves the original observations.
 */
import {assertFrame, type fingerprint} from './compare';
import type {RecoveryMode} from './surfaces';
import {digest} from './digest';
import manifest from './fixtures/synthetic-v1/manifest.json';

type Signature = ReturnType<typeof fingerprint>;
type Pressure = {
  mode: RecoveryMode;
  panes: number;
  contexts: number;
  restoredContexts: number;
  counts: number[];
  restoreCounts?: number[];
  sampledPeak?: number;
  evictions: number;
};

/** Example: assertPressure(report) rejects a second live WebGL pane in the one-slot test. */
export function assertPressure({
  mode,
  panes,
  contexts,
  restoredContexts,
  counts,
  restoreCounts = [],
  sampledPeak = 0,
  evictions
}: Pressure) {
  if (Math.max(sampledPeak, contexts, ...counts, ...restoreCounts, restoredContexts) > 1)
    throw new Error('Live WebGL cap exceeded');
  if (restoredContexts !== 1) throw new Error('WebGL recovery failed');
  if (mode === 'over-pool') requireEviction(panes, contexts, evictions);
}

function requireEviction(panes: number, contexts: number, evictions: number) {
  if (panes < 2) throw new Error('Second visible pane missing');
  if (contexts !== 1) throw new Error('No live WebGL context under pressure');
  if (evictions < 1) throw new Error('No WebGL eviction reported');
}

type DeliveryEvidence = {writes: readonly {data: string}[]; lines: readonly {text: string}[]};
function checkDelivery(state: DeliveryEvidence) {
  const data = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  if (digest(data) !== manifest.rawBytes.sha256) throw new Error('Recovery delivery mismatch');
  if (
    !state.lines
      .map((line) => line.text)
      .join('')
      .includes(manifest.finalSentinel)
  )
    throw new Error('Missing sentinel');
}

type RecoveryVerdict = {
  report: Parameters<typeof assertPressure>[0];
  recovered: {state: DeliveryEvidence; signature: Signature};
  reference: {state: DeliveryEvidence; signature: Signature};
};

/** Example: a two-context sample rejects a recovery even when its final frame matches. */
export function verifyRecoveryVerdict({report, recovered, reference}: RecoveryVerdict) {
  const {mode} = report;
  checkDelivery(recovered.state);
  checkDelivery(reference.state);
  assertFrame(mode, reference.signature, recovered.signature);
  assertPressure(report);
}
