/** @file Drive the indexed palette fixture on the packaged renderer identified by the filmstrip launcher. */
import {writeFile, copyFile} from 'node:fs/promises';
import {filmstripLaunch, parseProbeArguments, runProbe} from './launch';
import {paletteBrowser} from './palette-browser';
import {runPalette} from './palette';

await runProbe(
  parseProbeArguments(process.argv.slice(2)),
  (probe) =>
    runPalette(probe, {
      browser: paletteBrowser(probe),
      writer: {write: writeFile, copy: copyFile},
      timer: {now: () => performance.now(), wait: (ms) => probe.page.waitForTimeout(ms)}
    }),
  filmstripLaunch
);
