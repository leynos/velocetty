/** @file Compose browser recovery, evidence retention and the final verdict. */
import type {RecoveryInput, RecoveryFrame, RecoveryBrowserPorts} from './recovery-driver';
import {browserRecoveryPorts, runReferenceReplay, driveRecoveryScenario} from './recovery-driver';
import {createRecoveryObserver, type RecoveryObserver} from './recovery-observer';
import {recoveryEvidence, retainContextEvidence, type ContextJournal} from './recovery-evidence';
import {buildRecoveryReport} from './recovery-report';
import {verifyRecoveryVerdict} from './recovery-verdict';
import {resetProbe} from './probe';
import {deliverSchedule} from './pty';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';

export {buildRecoveryReport, recoveryDecision, recoveryTelemetry} from './recovery-report';
export {verifyRecoveryVerdict} from './recovery-verdict';
export {observeRestore} from './recovery-driver';

type RecoveryPorts = Readonly<{
  evidence: Readonly<{
    createJournal: typeof recoveryEvidence;
    retain: typeof retainContextEvidence;
    createObserver: typeof createRecoveryObserver;
  }>;
  scenario: Readonly<{
    browser: RecoveryBrowserPorts;
    drive: typeof driveRecoveryScenario;
    reference: (input: RecoveryInput) => Promise<RecoveryFrame>;
    fonts: typeof mountMeasureAndRemoveFontSample;
  }>;
  report: Readonly<{
    measure: typeof buildRecoveryReport;
    verify: typeof verifyRecoveryVerdict;
  }>;
}>;

const browserRecovery: RecoveryPorts = {
  evidence: {
    createJournal: recoveryEvidence,
    retain: retainContextEvidence,
    createObserver: createRecoveryObserver
  },
  scenario: {
    browser: browserRecoveryPorts,
    drive: driveRecoveryScenario,
    reference: (input) => runReferenceReplay(input, resetProbe, deliverSchedule),
    fonts: mountMeasureAndRemoveFontSample
  },
  report: {measure: buildRecoveryReport, verify: verifyRecoveryVerdict}
};

/** Example: recovery(input) retains the comparison before enforcing recovery invariants. */
export async function recovery(input: RecoveryInput, ports: RecoveryPorts = browserRecovery) {
  const journal = ports.evidence.createJournal(input.destination, input.mode);
  const observe = ports.evidence.createObserver(journal);
  return ports.evidence.retain(input.destination, input.mode, async (data) => {
    const measurement = await measureRecovery({input, data, ports, observe});
    // Retain the measured report even when a later verdict rejects it.
    await observe({type: 'report', report: measurement.report});
    ports.report.verify(measurement);
    await observe({type: 'stage', stage: 'complete'});
    return measurement.report;
  });
}

async function measureRecovery({
  input,
  data,
  ports,
  observe
}: Readonly<{
  input: RecoveryInput;
  data: ContextJournal;
  ports: RecoveryPorts;
  observe: RecoveryObserver;
}>) {
  const {scenario, reference} = await beforeReference(
    async () => {
      const observed = await ports.scenario.drive(input, observe, data, ports.scenario.browser);
      const {restoreCounts, pairs, sampledPeak} = observed;
      await observe({type: 'stage', stage: 'reference', details: {restoreCounts, pairs, sampledPeak}});
      return observed;
    },
    () => ports.scenario.reference(input)
  );
  const {restoreCounts, pairs} = scenario;
  await observe({type: 'image', suffix: '-reference', image: reference.image});
  await observe({type: 'stage', stage: 'comparison', details: {restoreCounts, pairs}});
  return ports.report.measure(input.mode, await ports.scenario.fonts(input.page), scenario, reference);
}

/** Example: the reference replay waits until the recovery observation has finished. */
export async function beforeReference<S, R>(observe: () => Promise<S>, resetAndReplay: () => Promise<R>) {
  const scenario = await observe();
  const reference = await resetAndReplay();
  return {scenario, reference};
}
