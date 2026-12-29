/**
 * @file Parse the pool replay command and connect its launch adapters.
 *
 * Scenario sequencing lives in `pool-scenario.ts`; this entry point reads the
 * command line once, builds the explicit profile and writer ports, and starts
 * the shared Electron lifecycle from `launch.ts`.
 */
import {createRecorder} from './pool-recorder';
import {poolWriter} from './pool-evidence';
import {panes} from './pool-probe';
import {waitForCondition} from '../testUtils/wait-for-condition';
import {runProbe} from './launch';
import {poolLaunch, poolOptions} from './pool-launch';
import {runPoolScenario} from './pool-scenario';

const options = poolOptions(process.argv.slice(2));

await runProbe(
  options,
  async (probe) => {
    const writer = poolWriter(probe.page, probe.destination);
    const capture = createRecorder(
      {
        read: () => panes(probe.page),
        wait: waitForCondition,
        cap: options.cap,
        actual: probe.actual,
        capacityMs: options.timeouts.conditionMs
      },
      writer
    );
    const state = await runPoolScenario(probe, capture, writer, {
      ...options,
      timeouts: {...options.timeouts, wait: waitForCondition}
    });
    console.log(
      JSON.stringify({
        actual: probe.actual,
        cap: options.cap,
        checkpoints: state.checkpoints.map(({name, webgl}) => ({name, webgl}))
      })
    );
  },
  poolLaunch(options)
);
