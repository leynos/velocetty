/**
 * @file Verify recorded atlas samples independently of the browser and filesystem.
 * atlas-trial.ts saves observations first so failed glyphs.ts checks retain evidence.
 */
import assert from 'node:assert/strict';
import type {AtlasState} from './atlas-queries';
import {type measureEnvironment, verifyCoverage} from './atlas-fonts';
import {verifyGlyphs, verifyReturn, verifyFontSample} from './glyphs';

/** Example: verifyState(initial, 'webgl') requires exactly one live context. */
export function verifyState(state: AtlasState, actual: string, contexts = Number(actual === 'webgl')) {
  if (state.actual !== actual) throw new Error('Renderer changed during trial');
  if (state.contexts !== contexts) throw new Error('Wrong context count');
  if (state.cols < 60 || state.rows < 18) throw new Error('Insufficient grid');
  verifyGlyphs(state);
}

type SplitState = AtlasState & {glyphHash: string};
/** Example: verifyFallback(reference, fallback) compares all occupied rows at the same scale. */
export function verifyFallback(reference: SplitState, fallback: SplitState) {
  verifyState(fallback, reference.actual, 1);
  assert.equal(fallback.cols, reference.cols, 'Fallback width changed');
  assert.deepEqual([fallback.rows, fallback.scale], [reference.rows, reference.scale], 'Fallback geometry changed');
  verifyReturn(reference.glyphHash, fallback.glyphHash);
}

type Environment = Awaited<ReturnType<typeof measureEnvironment>>;

function checkStyle(sample: Environment['fonts'], mono: string, fontFiles: Environment['fontFiles']) {
  verifyFontSample(sample, mono);
  if (sample.some((font) => font.isCustomFont)) throw new Error('Unexpected web font');
  verifyCoverage(
    fontFiles,
    sample.map((font) => font.postScriptName)
  );
}

/** Example: verifyEnvironment(environment) checks the selected faces for each style. */
export function verifyEnvironment({
  unicode,
  options,
  fonts,
  styledFonts,
  fontFiles
}: Awaited<ReturnType<typeof measureEnvironment>>) {
  checkStyle(fonts, 'DejaVuSansMono', fontFiles);
  checkStyle(styledFonts.bold, 'DejaVuSansMono-Bold', fontFiles);
  checkStyle(styledFonts.italic, 'DejaVuSansMono-Oblique', fontFiles);
  if (unicode !== '11') throw new Error('Unexpected Unicode width policy');
  if (options.fontFamily !== 'DejaVu Sans Mono' || options.fontSize !== 14) throw new Error('Unexpected font request');
}

/** Example: rejectStale(stale, initial.hash) requires a real visual difference. */
export function rejectStale(stale: AtlasState, expected: string) {
  verifyGlyphs(stale);
  assert.throws(() => verifyReturn(expected, stale.hash), /Returning page differs/);
}

/** Example: verifyMemory([]) rejects an absent measurement instead of reporting zero. */
export function verifyMemory(memory: readonly (readonly [string, number])[]) {
  if (
    memory.length === 0 ||
    memory.some(([, size]) => !Number.isFinite(size) || size < 0) ||
    !memory.some(([, size]) => size > 0)
  )
    throw new Error('Invalid process working sets');
}
