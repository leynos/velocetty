/**
 * @file Provide deterministic atlas evidence, renderer and font fixtures to unit tests.
 * These fixtures use synthetic images and pinned metadata without launching Electron.
 */
import path from 'node:path';
import {atlasEvidence} from '../replay/atlas-evidence';
import {expectedGlyphs} from '../replay/glyphs';
import type {Environment} from '../replay/atlas-fonts';
import type {AtlasReader} from '../replay/atlas-queries';

export function atlasFixture() {
  const files = new Map<string, Buffer | string>();
  const evidence = atlasEvidence('reports', {
    binary: async (name, bytes) => {
      files.set(path.basename(name), bytes);
    },
    text: async (name, content) => {
      files.set(path.basename(name), content);
    }
  });
  const reader: AtlasReader = {
    state: async () => ({
      ...expectedGlyphs,
      cols: 104,
      rows: 22,
      scale: 1.2,
      events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
    }),
    image: async (inactive) => Buffer.from(inactive ? 'split' : 'original'),
    renderer: async (inactive) => (inactive ? 'canvas' : 'webgl'),
    contexts: async () => 1
  };
  return {files, evidence, reader};
}

export function atlasFontSample(mono: string) {
  return Object.entries({[mono]: 141, DejaVuSans: 512, DroidSansFallback: 17, NotoColorEmoji: 17}).map(
    ([postScriptName, glyphCount]) => ({
      postScriptName,
      familyName: postScriptName,
      glyphCount,
      isCustomFont: false
    })
  );
}

export function atlasEnvironmentFixture(): Environment {
  const hashes = {
    DejaVuSans: 'e2e84beccf0484f65e2cd66103936483f231896da30e1733c5dba6fb0a6f332d',
    DejaVuSansMono: '0b6b3306b2a686194c2a540550aea59ccd6ebf80d33717f91571e4210d5293fd',
    'DejaVuSansMono-Bold': '87db641e89f8281a3df50f99eb95dbdf7698cc27d92e9bcce46c603a3c52f7d9',
    'DejaVuSansMono-Oblique': '6b9637a83ccf19296c81b0e9a1c38b42d5b0f19f17f50e7bed2df9b43a805e43',
    DroidSansFallback: '2392015530438bafc48edfc4aee6d9de2387f627a6134d8ab3dfcc99d21c8240',
    NotoColorEmoji: 'b8e25ea68db82f9e4d0aee921f4420be2be39887bd5c893a2ad98710531f9d0c'
  };
  return {
    unicode: '11',
    options: {fontFamily: 'DejaVu Sans Mono', fontSize: 14},
    fonts: atlasFontSample('DejaVuSansMono'),
    styledFonts: {bold: atlasFontSample('DejaVuSansMono-Bold'), italic: atlasFontSample('DejaVuSansMono-Oblique')},
    fontFiles: Object.entries(hashes).map(([postScriptName, sha256]) => ({
      postScriptName,
      sha256,
      file: 'test.ttf',
      charset: '0-10ffff'
    }))
  };
}
