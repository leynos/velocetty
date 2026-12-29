/** @file Drive the indexed palette fixture on the packaged renderer identified by the filmstrip launcher. */
import {filmstripLaunch, parseProbeArguments, runProbe} from './launch';
import {runPalette} from './palette';

await runProbe(
  parseProbeArguments(process.argv.slice(2)),
  (probe) => runPalette(probe, () => performance.now()),
  filmstripLaunch
);
