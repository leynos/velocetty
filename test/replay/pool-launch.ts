/**
 * @file Adapt the shared launch.ts lifecycle to the real PTY pool workload.
 * The pool keeps the mounted buffer and uses the standard renderer and build checks.
 */
import {filmstripLaunch, parseProbeArguments, type RunProbePorts} from './launch';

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
    '--preserve-pty',
    '--coalesced-close'
  ]);
  if (poolFlags.some((flag) => !allowed.has(flag))) throw new Error('Unknown pool flag or unsupported cap');
  const probe = parseProbeArguments([...args.slice(0, 5), ...flags.filter((flag) => flag === '--stress')]);
  const disableGPU = flags.includes('--disable-gpu');
  if (disableGPU && probe.renderer === 'webgl')
    throw new Error('GPU-disabled runs require the actual fallback renderer');
  const fallback = expectedFallback(probe, flags);
  const coalescedClose = flags.includes('--coalesced-close');
  return {...probe, fallback, disableGPU, coalescedClose, cap: 2, rounds: probe.rounds === 1 ? 1 : 6};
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
export function poolArgs(args: string[], disableGPU: boolean) {
  if (!disableGPU) return args;
  return [...gpuFlags, ...args.filter((arg) => !arg.startsWith('--use-angle='))];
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
    launch: (request) => filmstripLaunch.launch({...request, args: poolArgs(request?.args ?? [], options.disableGPU)}),
    installProbe: (page) => filmstripLaunch.installProbe(page, {size: null, buffer: 'preserve'})
  };
}
