/**
 * @file Measure atlas turnover in the mounted terminal. launch.ts runs each probe,
 * glyphs.ts supplies the workload and verifiers, and browser-fonts.ts mounts the sample.
 * atlas-trial.ts drives establish and turnover. atlas-checks.ts supplies verifyState,
 * verifyEnvironment and rejectStale. See docs/glyph-atlas-probe.md for the matrix.
 */
import {listInstalledFonts} from './atlas-fonts';
import {atlasEvidence} from './atlas-evidence';
import {fallbackReferenceRenderer} from './atlas-fallback';
import {compareReference, runTrial, type Turnover} from './atlas-trial';
import {parseProbeArguments, runProbe, filmstripLaunch} from './launch';

async function main() {
  const options = parseProbeArguments(process.argv.slice(2));
  const evidence = atlasEvidence(options.destination);
  let measured: Turnover | undefined;
  await runProbe(
    options,
    async (probe) => {
      measured = await runTrial(probe, evidence, listInstalledFonts);
    },
    filmstripLaunch
  );
  if (options.renderer !== 'webgl') return;
  const observed = measured;
  if (!observed?.fallback) throw new Error('Missing fallback observations');
  const renderer = fallbackReferenceRenderer(options.revision, observed.fallback.initial.actual);
  const destination = `${options.destination}-fallback-reference`;
  await runProbe(
    {...options, renderer, destination},
    (probe) => compareReference(probe, atlasEvidence(destination), observed, {trialEvidence: evidence}),
    filmstripLaunch
  );
}

await main();
