/**
 * @file Launch the mixed-width Electron replay documented in docs/baud-to-the-bone-reflow.md.
 * run.ts orchestrates the main trial. The independent control reuses the same evidence ports.
 */
import {filmstripLaunch, parseProbeArguments, runProbe} from './launch';
import {runNoSentinelControl} from './reflow/no-sentinel';
import {evidenceFor} from './reflow/evidence';
import {readersFor} from './reflow/observation';
import {runReflow} from './reflow/run';

// Only the original PTY owns the log. A second shell must never satisfy its resize checks.
const shellCommand = `
log="$HOME/resize-notifications"
(set -C; : > "$log") 2>/dev/null || exec sleep 900
trap 'stty size >> "$log"' WINCH
stty size >> "$log"
while :; do sleep 0.05; done
`;
const args = process.argv.slice(2);
const control = args.length === 6 && args[5] === '--no-sentinel-control';
const options = parseProbeArguments(control ? args.slice(0, 5) : args);
// Reflow requires two simultaneous renderers. Context eviction belongs to the pool replay.
const webGLRendererMaxContexts = options.renderer === 'webgl' ? 2 : 1;
await runProbe(
  options,
  async (probe) => {
    const evidence = evidenceFor(probe.page, probe.destination);
    const readers = readersFor(probe);
    if (control) return runNoSentinelControl(probe, evidence, readers.snapshot);
    await runReflow(probe, {readers, evidence, webGLRendererMaxContexts});
  },
  {
    ...filmstripLaunch,
    seedProfile: (profile, renderer) =>
      filmstripLaunch.seedProfile(profile, renderer, {shellCommand, webGLRendererMaxContexts})
  }
);
