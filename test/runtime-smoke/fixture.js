/**
 * @file Exercise the scoped xterm 6 DOM-to-WebGL transition for the #318 baseline.
 * fixture.html loads this bundle in the window created by main.mjs. The launcher
 * calls exercise to check text retention, resize and atlas creation.
 */
import {Terminal} from '@xterm/xterm';
import {WebglAddon} from '@xterm/addon-webgl';

function checkRenderer(term, addon) {
  const output = term.buffer.active.getLine(0).translateToString(true);
  if (output !== 'DOM WebGL') throw new Error('Lost text across renderer transition');
  if (!addon.textureAtlas) throw new Error('No WebGL atlas');
  if (term.cols !== 50) throw new Error('Resize did not reach xterm');
  return output;
}

async function exercise() {
  const term = new Terminal({cols: 40, rows: 8});
  term.open(document.querySelector('#terminal'));
  const write = (text) => new Promise((resolve) => term.write(text, resolve));
  await write('DOM');
  if (!document.querySelector('.xterm-rows')) throw new Error('Missing DOM renderer');
  const addon = new WebglAddon();
  term.loadAddon(addon);
  term.resize(50, 10);
  await write(' WebGL');
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const output = checkRenderer(term, addon);
  term.dispose();
  return output;
}

globalThis.exercise = exercise;
