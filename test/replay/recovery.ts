/** @file Compare a recovered pane with foreground output at the same fitted geometry. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {assertFrame, fingerprint, mismatch} from './compare';
import {liveContexts} from './contexts';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {metadata, measurePlatformFonts} from './metrics';
import {digest, paint, picture, sampleRestoreFrames} from './presentation';
import {snapshot, resetProbe} from './probe';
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

async function runReferenceReplay({page, home, trace}: Input, reset: typeof resetProbe, send: typeof deliverSchedule) {
  await reset(page);
  await paint(page);
  await send(page, home, trace, {start: 0, end: trace.length});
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
  const sampledFrames = sampleRestoreFrames(page, start);
  await waitForParser(page, trace.length);
  const frames = await sampledFrames;
  const recovered = await readFrame(page);
  const settledLatency = performance.now() - start;
  const restoredContexts = await liveContexts(page);
  const reference = await runReferenceReplay(input, resetProbe, deliverSchedule);
  const environment = await metadata(app);
  const difference = mismatch(reference.signature, recovered.signature);
  const firstCurrent = frames.find(({hash}) => hash === reference.signature.picture);
  const latency = firstCurrent?.elapsed ?? settledLatency;
  const report = {
    mode,
    contexts,
    panes,
    restoredContexts,
    ...pressure,
    before,
    after: recovered.state,
    latency,
    settledLatency,
    presentationSamples: frames.map(({hash, elapsed}) => ({hash, elapsed})),
    firstCurrentSample: firstCurrent ? frames.indexOf(firstCurrent) : null,
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts,
    signature: recovered.signature,
    reference: reference.signature,
    difference,
    environment,
    platformFonts: await measurePlatformFonts(page)
  };
  await writeFile(path.join(destination, `${mode}.json`), JSON.stringify(report));
  await writeFile(path.join(destination, `${mode}.png`), recovered.image);
  for (const [index, frame] of frames.entries()) {
    await writeFile(path.join(destination, `${mode}-sample-${index}.png`), frame.image);
  }
  await writeFile(path.join(destination, `${mode}-reference.png`), reference.image);
  checkDelivery(recovered.state);
  checkDelivery(reference.state);
  assertFrame(mode, reference.signature, recovered.signature);
  assertPressure(report);
  console.log(mode, latency, recovered.state.cursor);
}
