/**
 * @file Launch scrolling-region measurements and persist their top-level status.
 * The runner receives resolved paths and renderer settings independently of the CLI environment.
 */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {ReplayMismatch, runScrollingRegion} from './runner';

const destination = process.argv[2];
if (!destination) throw new Error('Pass a scratch evidence directory');
let requestedRenderer: 'dom' | 'canvas' | 'webgl' = 'webgl';
if (process.argv.includes('--canvas')) requestedRenderer = 'canvas';
if (process.argv.includes('--dom')) requestedRenderer = 'dom';
const isStress = process.argv.includes('--stress');
const buildRoot = path.resolve(process.env.BAUD_APP_ROOT ?? process.cwd());
const gpuFlags =
  process.env.BAUD_DISABLE_GPU === '1' ? ['--disable-gpu', '--ozone-platform=x11'] : ['--use-angle=swiftshader'];

await mkdir(destination, {recursive: true});
try {
  const report = await runScrollingRegion({buildRoot, destination, requestedRenderer, isStress, gpuFlags});
  await writeFile(path.join(destination, 'report.json'), JSON.stringify(report, null, 2));
  console.log(
    `${report.xterm} ${report.backend}: ${report.trace.cycles} cycles, ${report.trace.checkpoints.length} checkpoints each`
  );
} catch (error) {
  await writeFile(
    path.join(destination, 'failure.json'),
    JSON.stringify(
      {
        status: error instanceof ReplayMismatch ? 'unclassified_mismatch' : 'infrastructure_failure',
        error: String(error)
      },
      null,
      2
    )
  );
  throw error;
}
