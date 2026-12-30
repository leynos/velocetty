/**
 * @file Exercise xterm 6 rendering and synchronized output for the #318 baseline.
 * fixture.html loads this bundle in the Electron window created by main.mjs.
 */
import {Terminal} from '@xterm/xterm';
import {WebglAddon} from '@xterm/addon-webgl';

const FRAME_COUNT = 2;
let terminal;
let webglAddon;

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

async function waitForPaint() {
  for (let frame = 0; frame < FRAME_COUNT; frame += 1) await nextFrame();
}

function write(text) {
  return new Promise((resolve) => terminal.write(text, resolve));
}

function firstLine() {
  return terminal.buffer.active.getLine(0)?.translateToString(true) ?? '';
}

function bounds() {
  const rect = terminal.element.getBoundingClientRect();
  return {
    x: Math.floor(rect.x),
    y: Math.floor(rect.y),
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height)
  };
}

async function clear() {
  await write('\u001B[2J\u001B[H');
  await waitForPaint();
  return firstLine();
}

async function writeGlyph(glyph) {
  if (!/^[A-Z0-9]$/.test(glyph)) throw new Error('Expected one visible ASCII glyph');
  await clear();
  await write(glyph);
  await waitForPaint();
  return firstLine();
}

async function open() {
  terminal = new Terminal({
    cols: 40,
    rows: 8,
    cursorBlink: false,
    cursorInactiveStyle: 'none',
    fontFamily: 'monospace',
    fontSize: 18,
    theme: {background: '#101820', foreground: '#f4f7fa'}
  });
  terminal.open(document.querySelector('#terminal'));
  await write('DOM');
  await waitForPaint();
  const rows = document.querySelector('.xterm-rows');
  if (!rows?.textContent.includes('DOM')) throw new Error('Missing presented DOM text');
  return {bounds: bounds(), buffer: firstLine(), cols: terminal.cols, rows: terminal.rows};
}

async function transitionToWebgl() {
  await clear();
  await write('DOM');
  webglAddon = new WebglAddon();
  terminal.loadAddon(webglAddon);
  terminal.resize(50, 10);
  await write(' WebGL');
  await waitForPaint();

  const result = {bounds: bounds(), buffer: firstLine(), cols: terminal.cols, rows: terminal.rows};
  if (result.buffer !== 'DOM WebGL') throw new Error('Lost text across renderer transition');
  if (!webglAddon.textureAtlas) throw new Error('No WebGL texture atlas');
  if (result.cols !== 50 || result.rows !== 10) throw new Error('Resize did not reach xterm');
  return result;
}

async function beginSynchronizedRedraw() {
  await writeGlyph('A');
  await write('\u001B[?2026h');
  await waitForPaint();
  return firstLine();
}

async function redraw(glyph) {
  if (!/^[A-Z0-9]$/.test(glyph)) throw new Error('Expected one visible ASCII glyph');
  // Redraw without a frame barrier between writes in the same parser batch.
  const burst = Array.from({length: 32}, (_, index) => `\u001B[H${index % 10}`).join('');
  await write(`${burst}\u001B[H${glyph}`);
  await waitForPaint();
  return firstLine();
}

async function endSynchronizedRedraw() {
  await write('\u001B[?2026l');
  await waitForPaint();
  return firstLine();
}

// Never write another byte here. A later write could itself trigger a repaint.
async function waitForRecovery() {
  if (!terminal.modes.synchronizedOutputMode) throw new Error('Abandoned update was not armed');
  const deadline = performance.now() + 2500;
  while (terminal.modes.synchronizedOutputMode) {
    if (performance.now() >= deadline) throw new Error('Abandoned update did not recover');
    await nextFrame();
  }
  await waitForPaint();
  return firstLine();
}

function dispose() {
  webglAddon?.dispose();
  terminal?.dispose();
}

globalThis.probe = {
  beginSynchronizedRedraw,
  bounds,
  clear,
  dispose,
  endSynchronizedRedraw,
  open,
  redraw,
  transitionToWebgl,
  waitForRecovery,
  writeGlyph
};
