/**
 * @file Coordinate terminal observations with the injected evidence writer.
 * The filmstrip launcher owns Electron and cleanup. The PTY driver owns each
 * screen until the read succeeds and the checkpoint is acknowledged.
 */
import type {Probe} from './launch';
import {createEvidence, type CapabilityPorts} from './capability-files';
import {collectCheckpoints, readScreen, verifyScreens} from './pty-screens';
import {writeFramesAndCapture, verifyFrames} from './vt-frames';
import {verifyCursor, verifySamples, verifyWidths} from './width-policy';

type Evidence = ReturnType<typeof createEvidence>;

/** Example: checkReports('5.3', files) rejects a cursor drift before accepting the width sample. */
export async function checkReports(revision: string, files: Pick<Evidence, 'read' | 'failed'>) {
  if (await files.failed()) throw new Error('ucs-detect failed');
  verifyCursor(revision, await files.read('cursor.json'));
  verifyWidths(revision, await files.read('widths.json'));
  verifySamples(revision, await files.read('samples.json'));
}

type Resizable = {resize: (columns: number, rows: number) => void};

/** Example: pinGrid() constrains fit requests until the returned callback restores resize. */
export function pinGrid(target: Resizable | null = null) {
  const term = target ?? globalThis.__baudProbe.term;
  const resize = term.resize;
  const own = Object.getOwnPropertyDescriptor(term, 'resize');
  const fit = () => resize.call(term, 80, 24);
  fit();
  term.resize = fit;
  return () => {
    if (own) Object.defineProperty(term, 'resize', own);
    else Reflect.deleteProperty(term, 'resize');
  };
}

async function setUpGrid(page: Probe['page']) {
  const handle = await page.evaluateHandle(pinGrid, null);
  return async () => {
    try {
      await handle.evaluate((restore) => restore());
    } finally {
      await handle.dispose();
    }
  };
}

type IdentityPorts = Readonly<{
  settle: () => Promise<void>;
  read: () => Promise<{unicode: string; renderer: string}>;
}>;

function identityPorts(page: Probe['page']): IdentityPorts {
  return {
    settle: () => page.waitForTimeout(1000),
    read: () =>
      page.evaluate(() => ({
        unicode: globalThis.__baudProbe.term.unicode.activeVersion,
        renderer: document.querySelector('.term_active .xterm-rows') ? 'dom' : 'canvas'
      }))
  };
}

/** Example: an unsupported Unicode version aborts before publishing runtime.json. */
export async function persistIdentity(
  {revision, build}: Pick<Probe, 'revision' | 'build'>,
  files: Pick<Evidence, 'write'>,
  ports: IdentityPorts
) {
  await ports.settle();
  const runtime = await ports.read();
  if (runtime.unicode !== '11') throw new Error('Expected Unicode 11');
  const {kind, sha256} = build.artifact;
  await files.write('runtime.json', {revision, ...runtime, artifact: {kind, sha256}, xterm: build.xterm});
}

async function captureAnimation(page: Probe['page'], files: Evidence) {
  const frames = await writeFramesAndCapture(page);
  await files.write('frames.json', frames);
  verifyFrames(frames);
}

async function capturePty({page, revision}: Probe, files: Evidence) {
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText('bash "$HOME/measure"');
  await page.keyboard.press('Enter');

  const screens = await collectCheckpoints({
    wait: files.wait,
    read: () => readScreen(page),
    acknowledge: files.acknowledge
  });
  await files.write('screens.json', screens);
  verifyScreens(revision, screens);
  await files.complete();
}

type Operations = {
  prepare: () => Promise<() => void | Promise<void>>;
  identify: () => Promise<void>;
  animate: () => Promise<void>;
  measure: () => Promise<void>;
  retain: () => Promise<void>;
  verify: () => Promise<void>;
};

/** Example: runCapture(operations) restores the grid even when a frame fails verification. */
export async function runCapture(operations: Operations) {
  try {
    const restore = await operations.prepare();
    try {
      await operations.identify();
      await operations.animate();
      await operations.measure();
    } finally {
      await restore();
    }
  } finally {
    await operations.retain();
  }
  await operations.verify();
}

type CapabilityProbe = Probe & Readonly<{files: Evidence}>;

/** Example: each callback binds its own launcher-provided profile directory. */
export function capabilityWork(
  ports: CapabilityPorts,
  work: (probe: CapabilityProbe) => Promise<void> = captureCapabilities
) {
  return (probe: Probe) => work({...probe, files: createEvidence(probe, ports)});
}

function captureCapabilities(probe: CapabilityProbe) {
  const {files} = probe;
  return runCapture({
    prepare: () => setUpGrid(probe.page),
    identify: () => persistIdentity(probe, files, identityPorts(probe.page)),
    animate: () => captureAnimation(probe.page, files),
    measure: () => capturePty(probe, files),
    retain: files.retain,
    verify: () => checkReports(probe.revision, files)
  });
}
