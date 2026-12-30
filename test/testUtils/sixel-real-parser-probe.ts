/** @file Run small real-addon Sixel cases in an independently timed child. */
import {setupHappyDom} from './happy-dom';
import {loadImages} from '../../lib/utils/sixel-bounds';
import type {SixelDiagnostic} from '../../lib/utils/sixel-handler-adapter';

const write = (terminal: import('xterm').Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve));

function probeOptions(diagnostics: SixelDiagnostic[]) {
  const report = (diagnostic: SixelDiagnostic) => diagnostics.push(diagnostic);
  if (process.argv[2] === 'reduced') return {limits: {axis: 8, pixels: 64}, report};
  return {report};
}

const mode = process.argv[2];
const width = mode === 'height-only' ? 1 : 0;
const height = mode === 'production-over-limit' || mode === 'height-only' ? 4097 : 33;

async function runProbe() {
  const cleanup = await setupHappyDom();
  const diagnostics: SixelDiagnostic[] = [];
  let paintedImageCount = 0;
  let terminal: import('xterm').Terminal | undefined;

  try {
    Object.defineProperty(globalThis, 'ImageData', {
      configurable: true,
      value: class {}
    });
    const [{Terminal}, {ImageAddon}] = await Promise.all([import('xterm'), import('xterm-addon-image')]);
    terminal = new Terminal({cols: 60, rows: 20});
    const loadResult = loadImages(terminal, true, ImageAddon, probeOptions(diagnostics));
    if (loadResult.status !== 'loaded') throw new Error('The real image add-on did not load');
    terminal.open(document.createElement('div'));
    const canvasPrototype = Object.getPrototypeOf(document.createElement('canvas'));
    Object.defineProperty(canvasPrototype, 'getContext', {
      configurable: true,
      value: () => ({
        putImageData: () => {
          paintedImageCount += 1;
        }
      })
    });

    const smallImage = '\x1BPq#1;2;100;0;0!4~\x1B\\';
    for (let attempt = 0; attempt < 5 && paintedImageCount === 0; attempt += 1) {
      await write(terminal, `${smallImage}A`);
    }
    if (paintedImageCount !== 1) throw new Error('The small real Sixel fixture did not reach canvas painting');

    const beforeInvalid = {x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY};
    await write(terminal, `\x1BPq"1;1;${width};${height}-\x1B\\`);
    const afterInvalid = {x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY};
    await write(terminal, 'X');
    const afterText = {x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY};
    const paintsAfterInvalid = paintedImageCount;

    await write(terminal, `${smallImage}B`);
    const observation = {
      loadStatus: loadResult.status,
      beforeInvalid,
      afterInvalid,
      afterText,
      paintsAfterInvalid,
      paintsAfterNormal: paintedImageCount,
      diagnostics
    };
    process.stdout.write(`${JSON.stringify(observation)}\n`);
  } finally {
    terminal?.dispose();
    cleanup();
  }
}

try {
  await runProbe();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : 'Sixel parser probe failed';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
