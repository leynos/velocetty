/** @file Compare a recovered pane with foreground output at the same fitted geometry. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {assertFrame, fingerprint, mismatch} from './compare';
import {liveContexts} from './contexts';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {metadata, platformFonts} from './metrics';
import {digest, paint, picture} from './presentation';
import {snapshot} from './probe';
import {deliverSchedule, waitForParser} from './pty';
import {hide} from './surfaces';
import {assertPressure, sampleContexts} from './pressure';

type Input = {app: ElectronApplication; page: Page; home: string; mode: string; trace: Buffer; destination: string};

async function readFrame(page: Page) {
  await paint(page);
  const image = await picture(page);
  const state = await snapshot(page);
  return {image, state, signature: fingerprint(state, digest(image))};
}

async function control({page, home, trace}: Input) {
  await page.evaluate(() => {
    const probe = globalThis.__baudProbe;
    probe.term.reset();
    probe.writes.length = 0;
    probe.frames.length = 0;
  });
  await paint(page);
  await deliverSchedule(page, home, trace, {start: 0, end: trace.length});
  return readFrame(page);
}

function checkDelivery(state: Awaited<ReturnType<typeof snapshot>>) {
  const data = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  if (digest(data) !== manifest.rawBytes.sha256) throw new Error('Recovery delivery mismatch');
  if (
    !state.lines
      .map((line) => line.text)
      .join('')
      .includes(manifest.finalSentinel)
  )
    throw new Error('Missing sentinel');
}

/** Example: recovery(input) measures time to the first verified current screenshot. */
export async function recovery(input: Input) {
  const {app, page, home, mode, trace, destination} = input;
  const restore = await hide(page, app, mode);
  const contexts = await liveContexts(page);
  const panes = await page.locator('.term_wrapper .xterm-screen:visible').count();
  // Restore on PTY writer completion. Parser backlog and the production
  // presentation deadline must remain observable during recovery.
  const delivery = deliverSchedule(page, home, trace, {start: 0, end: trace.length, barrier: 'writer'});
  const pressure = mode === 'over-pool' ? await sampleContexts(page, delivery) : {schedule: await delivery, counts: []};
  const before = await snapshot(page);
  const start = performance.now();
  await restore();
  await waitForParser(page, trace.length);
  const recovered = await readFrame(page);
  const latency = performance.now() - start;
  const restoredContexts = await liveContexts(page);
  const reference = await control(input);
  const environment = await metadata(app);
  const difference = mismatch(reference.signature, recovered.signature);
  const report = {
    mode,
    contexts,
    panes,
    restoredContexts,
    ...pressure,
    before,
    after: recovered.state,
    latency,
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts,
    signature: recovered.signature,
    reference: reference.signature,
    difference,
    environment,
    platformFonts: await platformFonts(page)
  };
  await writeFile(path.join(destination, `${mode}.json`), JSON.stringify(report));
  await writeFile(path.join(destination, `${mode}.png`), recovered.image);
  await writeFile(path.join(destination, `${mode}-reference.png`), reference.image);
  checkDelivery(recovered.state);
  checkDelivery(reference.state);
  assertFrame(mode, reference.signature, recovered.signature);
  assertPressure(report);
  console.log(mode, latency, recovered.state.cursor);
}
