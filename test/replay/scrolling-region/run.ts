/**
 * @file Launch scrolling-region measurements and persist their top-level status.
 * The runner receives resolved paths and renderer settings independently of the CLI environment.
 */
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {liveContexts} from '../contexts';
import {installProbe, snapshot} from '../probe';
import {fileChannel, fileExists} from './channel';
import {geometry} from './oracle';
import {runReport, type ReportOptions} from './report';
import {failureReport, writeCycle} from './evidence';
import {runScrollingRegion, rendererBackend, type RegionRun} from './launch';
import {createDelivery, parsedLength} from './delivery';
import {pixelCapture} from './pixel-capture';
import {prepare, resetTerminal, runCycle, twoFrames} from './runner';

async function dependencyVersion(buildRoot: string, packagePath: string) {
  const contents = await readFile(path.join(buildRoot, packagePath), 'utf8');
  // SAFETY: These paths name installed package manifests, each of which has a version string.
  const metadata = JSON.parse(contents) as {version: string};
  return metadata.version;
}

function report(page: Page, home: string, options: ReportOptions) {
  const ports = {
    delivery: createDelivery(fileChannel(home), () => parsedLength(page)),
    capture: pixelCapture(page),
    reset: () => resetTerminal(page),
    settle: () => twoFrames(page),
    snapshot: () => snapshot(page)
  };
  return runReport(options, {
    prepare: () => prepare(page, ports),
    runCycle: (cycle) => runCycle(ports, cycle),
    createDirectory: async (directory) => {
      await mkdir(directory, {recursive: true});
    },
    writeCycle
  });
}

function launch(options: RegionRun) {
  return runScrollingRegion<Page>(options, {
    createEnvironment: createIsolatedE2EEnvironment,
    launch: (config) => _electron.launch(config),
    ready: waitForRendererReady,
    backend: (page) =>
      rendererBackend(
        () => liveContexts(page),
        () => page.locator('.term_active .xterm-rows').count()
      ),
    readVersion: dependencyVersion,
    exists: fileExists,
    install: (page) => installProbe(page, geometry),
    report
  });
}

/** Example: --dom overrides --canvas when both flags are present. */
export function parseRegionOptions(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string
): RegionRun {
  const destination = argv[2];
  if (!destination) throw new Error('Pass a scratch evidence directory');
  let requestedRenderer: 'dom' | 'canvas' | 'webgl' = 'webgl';
  if (argv.includes('--canvas')) requestedRenderer = 'canvas';
  if (argv.includes('--dom')) requestedRenderer = 'dom';
  const isStress = argv.includes('--stress');
  const buildRoot = path.resolve(cwd, env.BAUD_APP_ROOT ?? '.');
  const gpuFlags =
    env.BAUD_DISABLE_GPU === '1' ? ['--disable-gpu', '--ozone-platform=x11'] : ['--use-angle=swiftshader'];

  return {buildRoot, destination, requestedRenderer, isStress, gpuFlags};
}

async function main(options: RegionRun) {
  const {destination} = options;
  await mkdir(destination, {recursive: true});
  try {
    const report = await launch(options);
    await writeFile(path.join(destination, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
      `${report.xterm} ${report.backend}: ${report.trace.cycles} cycles, ${report.trace.checkpoints.length} checkpoints each`
    );
  } catch (error) {
    await writeFile(path.join(destination, 'failure.json'), JSON.stringify(failureReport(error), null, 2));
    throw error;
  }
}
if (import.meta.main) await main(parseRegionOptions(process.argv, process.env, process.cwd()));
