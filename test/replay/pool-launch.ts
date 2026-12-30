/**
 * @file Adapt the shared launch.ts lifecycle to the real PTY pool workload.
 * The pool keeps the mounted buffer and uses the standard renderer and build checks.
 */
import {poolWriter} from './pool-evidence';
import {panes} from './pool-probe';
import {observeFailure, saveOutcome} from './pool-recorder';
import {poolArgs, type PoolOptions} from './pool-options';
import {poolProfile} from './pool-profile';
import {filmstripLaunch, type RunProbePorts, type StartupFailure} from './launch';

export {poolOptions, poolArgs, shellCommand, type PoolOptions} from './pool-options';
export {poolProfile} from './pool-profile';

async function saveStartupFailure(options: PoolOptions, {step, page, error, build, actual}: StartupFailure) {
  const report = {
    stage: 'startup',
    step,
    expectedRevision: options.revision,
    expectedRenderer: options.renderer,
    build,
    actual,
    checkpoints: []
  };
  const observation = page
    ? await observeFailure(() => panes(page))
    : {observed: null, observationError: 'No Electron page available'};
  await saveOutcome(poolWriter(page, options.destination), report, {...observation, error});
}

/** Example: poolLaunch(options) preserves PTY output through build identification. */
export function poolLaunch(options: PoolOptions): RunProbePorts {
  return {
    ...filmstripLaunch,
    seedProfile: async (profile) => {
      await profile.seedFile({
        configDir: profile.velocettyConfigDir,
        fileName: 'config.json5',
        contents: JSON.stringify(poolProfile(options))
      });
    },
    launch: (request) =>
      filmstripLaunch.launch({
        ...request,
        args: poolArgs(request?.args ?? [], options.disableGPU, options.hardwareGPU)
      }),
    startupFailure: (failure) => saveStartupFailure(options, failure),
    installProbe: (page) => filmstripLaunch.installProbe(page, {size: null, buffer: 'preserve'})
  };
}
