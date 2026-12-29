/**
 * @file Adapt the shared launch.ts lifecycle to the real PTY pool workload.
 * The pool keeps the mounted buffer and uses the standard renderer and build checks.
 */
import {poolWriter} from './pool-evidence';
import {panes} from './pool-probe';
import {observeFailure, saveOutcome} from './pool-recorder';
import {filmstripLaunch, parseProbeArguments, type RunProbePorts, type StartupFailure} from './launch';

export const shellCommand = String.raw`for n in 1 2 3; do printf "P%s-%s\n" "$$" "$n"; done; exec sleep 900`;
const gpuFlags = [
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--disable-3d-apis',
  '--disable-webgl',
  '--disable-webgl2'
];

/** Example: a 5.5 WebGL build after the DOM migration needs --fallback=dom. */
export function poolOptions(args: string[]) {
  const flags = args.slice(5);
  const poolFlags = flags.filter((flag) => flag !== '--stress');
  const allowed = new Set([
    '--cap=2',
    '--fallback=dom',
    '--fallback=canvas',
    '--disable-gpu',
    '--hardware-gpu',
    '--preserve-pty',
    '--coalesced-close'
  ]);
  if (poolFlags.some((flag) => !allowed.has(flag))) throw new Error('Unknown pool flag or unsupported cap');
  const probe = parseProbeArguments([...args.slice(0, 5), ...flags.filter((flag) => flag === '--stress')]);
  const {disableGPU, hardwareGPU} = gpuMode(flags, probe.renderer);
  const fallback = expectedFallback(probe, flags);
  const coalescedClose = flags.includes('--coalesced-close');
  return {...probe, fallback, disableGPU, hardwareGPU, coalescedClose, cap: 2, rounds: probe.rounds === 1 ? 1 : 6};
}
function gpuMode(flags: string[], renderer: string) {
  const disableGPU = flags.includes('--disable-gpu');
  const hardwareGPU = flags.includes('--hardware-gpu');
  if (hardwareGPU && renderer !== 'webgl') throw new Error('Hardware runs require WebGL');
  if (disableGPU && renderer === 'webgl') throw new Error('GPU-disabled runs require the actual fallback renderer');
  return {disableGPU, hardwareGPU};
}

function defaultFallback(probe: ReturnType<typeof parseProbeArguments>) {
  if (probe.renderer !== 'webgl') return probe.renderer;
  return probe.revision === '6.0' ? 'dom' : 'canvas';
}

function expectedFallback(probe: ReturnType<typeof parseProbeArguments>, flags: string[]) {
  const overrides = flags.filter((flag) => flag.startsWith('--fallback='));
  if (overrides.length > 1) throw new Error('Specify one fallback');
  const fallback = overrides[0]?.slice(11) ?? defaultFallback(probe);
  if (probe.renderer !== 'webgl' && fallback !== probe.renderer)
    throw new Error('Fallback must match the expected renderer');
  return fallback;
}

export type PoolOptions = ReturnType<typeof poolOptions>;

/** Example: --disable-gpu still requests WebGL so startup must exercise fallback. */
export function poolProfile(options: PoolOptions) {
  return {
    config: {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc', '-c', shellCommand],
      webGLRendererMaxContexts: options.cap,
      webGLRenderer: options.renderer === 'webgl' || options.disableGPU,
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14
    },
    plugins: [],
    localPlugins: []
  };
}

/** Example: replace SwiftShader when testing GPU-disabled startup, preserving the entry path. */
export function poolArgs(args: string[], disableGPU: boolean, hardwareGPU = false) {
  if (!disableGPU && !hardwareGPU) return args;
  const filtered = args.filter((arg) => !arg.startsWith('--use-angle='));
  return disableGPU ? [...gpuFlags, ...filtered] : filtered;
}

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
