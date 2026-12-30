/**
 * @file Parse the context-pool command and enforce its renderer policy.
 *
 * `pool-launch.ts` uses these options to seed the profile and launch Electron.
 * Keep argument validation and GPU/fallback rules together, separate from the
 * profile object that is written into the isolated Velocetty configuration.
 */
import {defaultPtyTimeouts} from './pty-options';
import {parseProbeArguments} from './launch';

export const shellCommand = String.raw`for n in 1 2 3; do printf "P%s-%s\n" "$$" "$n"; done; exec sleep 900`;

const gpuFlags = [
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--disable-3d-apis',
  '--disable-webgl',
  '--disable-webgl2'
];

export const poolTimeouts = {
  fitDebounceMs: defaultPtyTimeouts.fitDebounceMs,
  conditionMs: 5000,
  paneOutputMs: 10_000,
  recencyChallengeMs: 5000
} as const;
export type PoolTimeouts = typeof poolTimeouts;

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
  return {
    ...probe,
    fallback,
    disableGPU,
    hardwareGPU,
    coalescedClose,
    cap: 2,
    rounds: probe.rounds === 1 ? 1 : 6,
    timeouts: poolTimeouts
  };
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

/** Example: remove SwiftShader only for the selected hardware or fallback run. */
export function poolArgs(args: string[], disableGPU: boolean, hardwareGPU = false) {
  if (!disableGPU && !hardwareGPU) return args;
  const filtered = args.filter((arg) => !arg.startsWith('--use-angle='));
  return disableGPU ? [...gpuFlags, ...filtered] : filtered;
}
