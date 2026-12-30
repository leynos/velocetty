/** @file Replay the recap corpus through #342's real PTY writer and mounted xterm. */
import {deepStrictEqual, strictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {_electron} from 'playwright';
import {waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {createPtyCommands} from '../pty';
import {localPtyFiles} from '../pty-files';
import {deliveredBytes, resetProbe} from '../probe';
import {filmstripLaunch, parseProbeArguments, runProbe, type Probe} from '../launch';
import {requiresStrictComparison} from '../filmstrip';
import {delivery} from './delivery';
import {recapCorpus, recapSchedule} from './corpus';
import {rates, recap} from './frames';
import {measurementTools, type TerminalPort} from './measure';
import {openCapture, collect, screenBounds, referenceImage} from './pictures';
import {persistImages} from './capture';
import {checkState} from './check';
import {evidence} from './evidence';

const frames = recap();
const corpus = recapCorpus();

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function checkCommittedCorpus() {
  const directory = new URL('../fixtures/recap-v1/', import.meta.url);
  const [manifest, bytes] = await Promise.all([
    readFile(new URL('manifest.json', directory), 'utf8'),
    readFile(new URL('trace.bin', directory))
  ]);
  deepStrictEqual(JSON.parse(manifest), corpus.manifest);
  if (!bytes.equals(corpus.bytes)) throw new Error('Committed recap corpus bytes changed');
}

async function seedInteractiveProfile(
  profile: Awaited<ReturnType<typeof filmstripLaunch.createProfile>>,
  renderer: Probe['actual']
) {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        webGLRendererMaxContexts: 1,
        webGLRenderer: renderer === 'webgl',
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14
      },
      plugins: [],
      localPlugins: []
    })
  });
}

async function captureState(
  probe: Probe,
  tools: Awaited<ReturnType<Probe['page']['evaluateHandle']>>,
  modes: {wrapDuringPaint: boolean; synchronized: boolean}
) {
  const state = await tools.evaluate((ops: ReturnType<typeof measurementTools>) =>
    ops.snapshot(globalThis.__baudProbe.term)
  );
  const released = await probe.page.evaluate(() => {
    // SAFETY: xterm 6 exposes this optional mode at runtime; xterm 5 omits it.
    const modes = globalThis.__baudProbe.term.modes as TerminalPort['modes'];
    return modes.synchronizedOutputMode !== true;
  });
  return {...state, ...modes, released};
}

async function deliverFrame({
  probe,
  commands,
  tools,
  index,
  start,
  rect
}: {
  probe: Probe;
  commands: ReturnType<typeof createPtyCommands>;
  tools: Awaited<ReturnType<Probe['page']['evaluateHandle']>>;
  index: number;
  start: number;
  rect: Awaited<ReturnType<typeof screenBounds>>;
}) {
  const frame = frames[index];
  const point = corpus.manifest.expectedCheckpoints[index];
  if (index === 0 || frame.cols !== frames[index - 1]?.cols) {
    await probe.page.evaluate(({columns, rows}) => globalThis.__baudProbe.term.resize(columns, rows), {
      columns: frame.cols,
      rows: frame.lines.length
    });
  }
  const middle = corpus.manifest.chunks[index * 2 + 1].offset;
  const first = await commands.deliverSchedule(probe.page, probe.home, corpus.bytes, {
    start,
    end: middle,
    io: localPtyFiles
  });
  const modes = await probe.page.evaluate(() => {
    // SAFETY: the optional mode is read only after checking the loaded xterm generation.
    const state = globalThis.__baudProbe.term.modes as TerminalPort['modes'];
    return {wrapDuringPaint: state.wraparoundMode, synchronized: state.synchronizedOutputMode === true};
  });
  const second = await commands.deliverSchedule(probe.page, probe.home, corpus.bytes, {
    start: middle,
    end: point.byteOffset,
    io: localPtyFiles
  });
  const actual = Buffer.from(await deliveredBytes(probe.page), 'hex');
  strictEqual(actual.length, point.byteOffset, `Delivered byte count at ${point.id}`);
  strictEqual(sha256(actual), point.prefixSha256, `Delivered byte hash at ${point.id}`);
  const state = await captureState(probe, tools, modes);
  checkState(frame, state, requiresStrictComparison(probe.revision));
  const reference = await referenceImage(probe, rect);
  return {
    id: point.id,
    byteOffset: point.byteOffset,
    expectedSha256: point.prefixSha256,
    deliveredBytes: actual.length,
    deliveredSha256: sha256(actual),
    requests: [...first.requested, ...second.requested],
    emissions: [...first.emitted, ...second.emitted],
    resized: index === 0 || frame.cols !== frames[index - 1]?.cols,
    columns: frame.cols,
    state,
    reference
  };
}

async function runRate(probe: Probe, rate: number, round: number, writer: ReturnType<typeof evidence>) {
  await resetProbe(probe.page);
  const commands = createPtyCommands(
    {rendererReady: waitForRendererReady, condition: waitForCondition},
    undefined,
    recapSchedule(corpus.manifest.chunks, rate)
  );
  const rect = await screenBounds(probe);
  const tools = await probe.page.evaluateHandle(measurementTools);
  const capture = await openCapture(probe, rect);
  const started = performance.now();
  let images: Awaited<ReturnType<typeof collect>>;
  const checkpoints = [];
  try {
    let start = 0;
    for (const frame of frames) {
      const result = await deliverFrame({probe, commands, tools, index: frame.index, start, rect});
      checkpoints.push({...result, observedAtMs: performance.now() - started});
      start = result.byteOffset;
    }
    await probe.page.waitForTimeout(200);
  } finally {
    images = await capture.evaluate(collect);
    await capture.dispose();
    await tools.dispose();
  }
  const references = await Promise.all(checkpoints.map((point) => writer.saveImage(point.reference)));
  const captured = await persistImages(images, writer.saveImage);
  const delivered = delivery(
    references,
    captured.map((frame) => frame.hash)
  );
  if (delivered.missing.includes(frames.length - 1)) throw new Error('Final PTY recap frame was not presented');
  await writer.report(`pty-${round}-${rate}`, {
    transport: 'pty',
    rate,
    elapsedMs: performance.now() - started,
    corpus: corpus.manifest.rawBytes,
    checkpoints: checkpoints.map(({reference: _image, ...point}) => point),
    references,
    captured,
    delivered
  });
  console.log('PTY recap', probe.actual, rate, checkpoints.length, delivered.distinct);
}

async function run(probe: Probe) {
  await probe.page.evaluate(() => globalThis.__baudProbe.uninstall());
  const commands = createPtyCommands({rendererReady: waitForRendererReady, condition: waitForCondition});
  const uninstall = await commands.prepare(probe.page, probe.home, corpus.manifest.geometry, localPtyFiles);
  try {
    const writer = evidence(probe);
    for (let round = 0; round < probe.rounds; round++) {
      for (const rate of rates) await runRate(probe, rate, round, writer);
    }
  } finally {
    await uninstall();
  }
}

await checkCommittedCorpus();
await runProbe(parseProbeArguments(process.argv.slice(2)), run, {
  ...filmstripLaunch,
  seedProfile: seedInteractiveProfile,
  installProbe: filmstripLaunch.installProbe
});
