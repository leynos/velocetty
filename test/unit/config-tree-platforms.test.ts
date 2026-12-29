/** @file KB-PATH-1 directory choices and the Windows single-file boundary. */
import {expect, test} from 'bun:test';

import {resolveConfigLocations as appLocations} from '../../app/config/config-tree';
import {resolveConfigLocations as cliLocations} from '../../shared/src/config/config-tree';
import {buildConfigTreeCase, platformFixture, type ConfigLocationInput} from '../testUtils/config-tree-domain';

const allFiles = {
  developmentConfig: true,
  developmentLegacy: true,
  hyperConfig: true,
  hyperLegacy: true,
  velocettyConfig: true
};

test.each([
  {platform: 'linux', directory: '/home/ada/.config/Velocetty'},
  {platform: 'darwin', directory: '/Users/ada/.config/Velocetty'}
] as const)('$platform only follows an absolute XDG_CONFIG_HOME', ({platform, directory}) => {
  const fixture = platformFixture(platform);
  for (const xdgState of ['unset', 'empty', 'relative', 'absolute'] as const) {
    const {input} = buildConfigTreeCase(fixture, xdgState, false, allFiles);
    expect(appLocations(input).velocettyDirectory).toBe(xdgState === 'absolute' ? '/xdg/Velocetty' : directory);
  }
});

const win = buildConfigTreeCase(platformFixture('win32'), 'absolute', true, allFiles);
const directory = String.raw`C:\Users\ada\AppData\Roaming\Velocetty`;
const settings = String.raw`C:\Users\ada\AppData\Roaming\Velocetty\config.json5`;

test('Windows ignores drive-relative, absolute and MSYS-style XDG paths', () => {
  for (const xdgConfigHome of ['C:xdg', String.raw`C:\xdg`, '/c/Users/x/.config', 'rel', '', undefined]) {
    expect(appLocations({...win.input, xdgConfigHome}).velocettyDirectory).toBe(directory);
  }
});

test.each([
  'present',
  'absent',
  'broken-link',
  'inaccessible'
] as const)('Windows only probes the roaming file when it is %s, even in development', (state) => {
  for (const resolve of [appLocations, cliLocations]) {
    const probes: string[] = [];
    const probe: ConfigLocationInput['probe'] = (candidate) => {
      probes.push(candidate);
      // Every alternative exists, including the old preview and Hyper paths.
      return candidate === settings ? state : 'present';
    };
    const result = resolve({...win.input, probe});
    expect(probes).toEqual([settings]);
    expect(result.config).toEqual({
      path: settings,
      tree: 'velocetty',
      exists: state === 'present' || state === 'broken-link',
      inspection: state === 'inaccessible' ? 'inaccessible' : 'ok'
    });
    expect(result.keybindingsPath).toBe(String.raw`C:\Users\ada\AppData\Roaming\Velocetty\keybindings.json5`);
    expect(result.shadowed).toEqual([]);
  }
});
