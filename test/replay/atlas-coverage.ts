/** @file Check observed font identities and character coverage without querying the host. */
import {fontSample} from './glyphs';

export const pinnedFiles: ReadonlyMap<string, string> = new Map(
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
