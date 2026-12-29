/**
 * @file Coordinate terminal observations with the injected evidence writer.
 * The filmstrip launcher owns Electron and cleanup. The PTY driver owns each
 * screen until the read succeeds and the checkpoint is acknowledged.
 */
import type {Probe} from './launch';
import type {createEvidence} from './capability-files';
import {collectCheckpoints, readScreen, verifyScreens} from './pty-screens';
import {replayFrames, verifyFrames} from './vt-frames';
import {verifyCursor, verifySamples, verifyWidths} from './width-policy';

type Evidence = ReturnType<typeof createEvidence>;

/** Example: checkReports('5.3', files) rejects a cursor drift before accepting the width sample. */
export async function checkReports(revision: string, files: Pick<Evidence, 'read' | 'failed'>) {
  if (await files.failed()) throw new Error('ucs-detect failed');
  verifyCursor(revision, await files.read('cursor.json'));
  verifyWidths(revision, await files.read('widths.json'));
  verifySamples(revision, await files.read('samples.json'));
}

/** Example: captureCapabilities(probe, files) records all screens before checking results. */
export async function captureCapabilities({page, revision, build}: Probe, files: Evidence) {
  try {
    await page.evaluate(() => {
      const {term} = globalThis.__baudProbe;
      const resize = term.resize.bind(term);
      resize(80, 24);
      term.resize = () => resize(80, 24);
    });
    await page.waitForTimeout(1000);
    const runtime = await page.evaluate(() => ({
      unicode: globalThis.__baudProbe.term.unicode.activeVersion,
      renderer: document.querySelector('.term_active .xterm-rows') ? 'dom' : 'canvas'
    }));

    const {kind, sha256} = build.artifact;
    await files.write('runtime.json', {revision, ...runtime, artifact: {kind, sha256}, xterm: build.xterm});
    if (runtime.unicode !== '11') throw new Error('Expected Unicode 11');
    const frames = await replayFrames(page);
    await files.write('frames.json', frames);
    verifyFrames(frames);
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
  } finally {
    await files.retain();
  }
  await checkReports(revision, files);
}
