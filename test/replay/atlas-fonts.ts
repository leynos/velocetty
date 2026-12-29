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

const pinnedFiles = new Map(
  Object.entries({
    DejaVuSans: 'e2e84beccf0484f65e2cd66103936483f231896da30e1733c5dba6fb0a6f332d',
    DejaVuSansMono: '0b6b3306b2a686194c2a540550aea59ccd6ebf80d33717f91571e4210d5293fd',
    'DejaVuSansMono-Bold': '87db641e89f8281a3df50f99eb95dbdf7698cc27d92e9bcce46c603a3c52f7d9',
    'DejaVuSansMono-Oblique': '6b9637a83ccf19296c81b0e9a1c38b42d5b0f19f17f50e7bed2df9b43a805e43',
    DroidSansFallback: '2392015530438bafc48edfc4aee6d9de2387f627a6134d8ab3dfcc99d21c8240',
    NotoColorEmoji: 'b8e25ea68db82f9e4d0aee921f4420be2be39887bd5c893a2ad98710531f9d0c'
  })
);

export type FontFile = Readonly<{postScriptName: string; file: string; sha256: string; charset: string}>;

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

function ranges(file: FontFile) {
  return file.charset.split(' ').map((range) => {
    const [start, end = start] = range.split('-').map((value) => Number.parseInt(value, 16));
    return {start, end};
  });
}

/** Example: reject a missing combining accent even if the glyph counts match. */
export function verifyCoverage(files: readonly FontFile[], names: readonly string[], sample = fontSample) {
  const coverage = names.flatMap((name) => {
    const matches = files.filter((file) => file.postScriptName === name);
    if (matches.length !== 1 || matches[0].sha256 !== pinnedFiles.get(name))
      throw new Error(`Unexpected font file for ${name}`);
    return ranges(matches[0]);
  });
  for (const symbol of new Set(sample)) {
    const point = symbol.codePointAt(0) ?? -1;
    if (!coverage.some(({start, end}) => point >= start && point <= end))
      throw new Error(`Missing glyph U+${point.toString(16)}`);
  }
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
