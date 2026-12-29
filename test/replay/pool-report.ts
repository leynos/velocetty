/**
 * @file Shape the final report for a context-pool replay.
 *
 * `pool-scenario.ts` owns the scenario transitions, while `pool-recorder.ts`
 * owns evidence writes. This module combines the completed observations with
 * the explicit launch options so report data cannot depend on ambient globals.
 */
import type {PoolReport} from './pool-evidence';
import type {Probe} from './launch';
import type {PoolOptions} from './pool-options';
import type {Driver} from './pool-driver';
import type {Recency} from './pool-recency';
import type {Cleanup} from './pool-cleanup';
import type {ExpectedPane} from './pool-checks';

export type PoolRunState = PoolReport & {
  cleanup: Cleanup[];
  driver?: Driver;
  recency?: Recency;
  expected: Map<string, ExpectedPane>;
};

/** Example: report the actual renderer, configured limits, and verified checkpoints. */
export function poolReport(probe: Probe, state: PoolRunState, options: PoolOptions) {
  const {driver, recency, cleanup, checkpoints, expected} = state;
  const {cap, fallback, disableGPU, hardwareGPU, coalescedClose, rounds, renderer} = options;
  return {
    build: probe.build,
    actual: probe.actual,
    cap,
    fallback,
    disableGPU,
    hardwareGPU,
    driver,
    recency,
    cleanup,
    coalescedClose,
    rounds,
    renderer,
    expected: [...expected.values()],
    negativeControls: state.negativeControls,
    checkpoints
  };
}
