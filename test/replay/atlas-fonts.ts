/**
 * @file Measure styled samples for the Linux atlas trial.
 * browser-fonts.ts obtains Chromium's selected faces. Fontconfig supplies the
 * installed character maps and file locations for those PostScript names.
 */
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {digest} from './digest';
import {fontSample} from './glyphs';
import {readFontOptions} from './probe';

import {pinnedFiles, type FontFile} from './atlas-coverage';

export type ListFontFiles = () => Promise<FontFile[]>;

/** Example: listInstalledFonts() fingerprints the six pinned Linux faces without persisting paths. */
export async function listInstalledFonts(): Promise<FontFile[]> {
  const listing = execFileSync('fc-list', ['-f', '%{postscriptname}\t%{file}\t%{charset}\n'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  const entries = listing
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([name]) => pinnedFiles.has(name));
  return Promise.all(
    entries.map(async ([postScriptName, file, charset]) => ({
      postScriptName,
      file: path.basename(file),
      sha256: digest(await readFile(file)),
      charset
    }))
  );
}

/** Example: fontPorts(page, listInstalledFonts) keeps queries separate from temporary DOM commands. */
export function fontPorts(page: Page, listFontFiles: ListFontFiles) {
  return {
    readOptions: () => readFontOptions(page),
    readUnicode: () => page.evaluate(() => globalThis.__baudProbe.term.unicode.activeVersion),
    mountAndRemove: (style: 'normal' | 'bold' | 'italic') => mountMeasureAndRemoveFontSample(page, fontSample, style),
    listFontFiles
  };
}

type FontPorts = ReturnType<typeof fontPorts>;

async function readEnvironment(ports: FontPorts) {
  const unicode = await ports.readUnicode();
  const options = await ports.readOptions();
  const fontFiles = await ports.listFontFiles();
  return {unicode, options, fontFiles};
}

/** Example: mountMeasureAndRemoveSamples(ports) removes each style before mounting the next. */
export async function mountMeasureAndRemoveSamples(ports: FontPorts) {
  const environment = await readEnvironment(ports);
  const fonts = await ports.mountAndRemove('normal');
  const bold = await ports.mountAndRemove('bold');
  const italic = await ports.mountAndRemove('italic');
  return {...environment, fonts, styledFonts: {bold, italic}};
}

export type Environment = Awaited<ReturnType<typeof mountMeasureAndRemoveSamples>>;
