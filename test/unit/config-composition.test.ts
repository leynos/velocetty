/** @file Composition checks for the defaults the `app/config.ts` root wires in. */
/*
 * The pure colour helpers are covered by `colours.test.ts`. What only the
 * composition root can get wrong is the wiring: which imported palette it
 * copies before decoration, and what decoration falls back to when a plugin
 * removes a colour or a later bundled-file read fails. Every case therefore
 * runs the production `decorateProfileConfig` entry point over the
 * composition root's own adapters.
 */
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {expect, mock, test} from 'bun:test';

import type {ColorMap, configOptions, parsedConfig} from '@shared/types/config';

import {createPluginLoader} from '../../app/plugins-load';
import {createPluginCssAdvice, type CssPlugin} from '../../app/plugin-css-advice';
import {createPluginCssLifecycle} from '../../app/plugin-css-lifecycle';
import {createPluginCssPorts} from '../../app/plugin-css-ports';
import {fallbackColors} from '../../app/utils/colours';
import {createWatchHarness, makeParsedConfig} from '../testUtils/config-watch-harness';

/**
 * A parsed configuration whose imported palette is `colors`.
 *
 * The palette is partial because that is what a user config supplies; the
 * composition root is what fills the remaining slots.
 */
const configWithPalette = (colors: Partial<ColorMap>): parsedConfig => {
  const parsed = makeParsedConfig({});
  // SAFETY: the importer stores the user's partial map as-is; only decoration
  // completes it, which is the behaviour under test.
  return {...parsed, config: {...parsed.config, colors: colors as ColorMap}};
};

/** Returns a decorator that removes one colour from a copy of the config. */
const removingColour =
  (colour: keyof ColorMap) =>
  (baseConfig: configOptions): configOptions => {
    const decorated = {...baseConfig, colors: {...baseConfig.colors}};
    // `ColorMap` types every slot as present; a plugin's runtime result may
    // omit one, which is exactly the case decoration has to repair.
    Reflect.deleteProperty(decorated.colors, colour);
    return decorated;
  };

/** Identity decoration, for cases about the palette layering alone. */
const keepingConfig = (baseConfig: configOptions): configOptions => baseConfig;

test.serial('decoration completes the imported palette from the last-resort colours', async () => {
  const harness = await createWatchHarness();
  try {
    harness.setConfig(configWithPalette({black: '#123456'}));
    harness.configModule.setup();

    const decorated = harness.configModule.decorateProfileConfig('default', (baseConfig) => ({
      ...baseConfig,
      colors: {...baseConfig.colors, red: '#654321'}
    }));

    // The imported black and the decorator's red survive, and every slot
    // neither names comes from the last-resort palette, so the map is total
    // for xterm. Whole-map equality states the last layer once for every slot.
    expect(decorated.colors).toEqual({...fallbackColors(), black: '#123456', red: '#654321'});
  } finally {
    mock.restore();
  }
});

test.serial('a plugin that removes a colour cannot remove the imported default', async () => {
  const harness = await createWatchHarness();
  try {
    // Deliberately unlike the fallback black, so equality with the fallback
    // cannot make a discarded imported colour look preserved.
    harness.setConfig(configWithPalette({black: '#123456', red: '#654321'}));
    harness.configModule.setup();

    const decorated = harness.configModule.decorateProfileConfig('default', removingColour('black'));

    expect(decorated.colors.black).toBe('#123456');
    expect(decorated.colors.red).toBe('#654321');
  } finally {
    mock.restore();
  }
});

test.serial('a later bundled-file read fault cannot change the decorated colours', async () => {
  const harness = await createWatchHarness();
  try {
    harness.setConfig(configWithPalette({black: '#123456'}));
    harness.configModule.setup();
    const first = harness.configModule.decorateProfileConfig('default', keepingConfig);
    expect(first.colors.black).toBe('#123456');

    // Decoration happens whenever a window or the preferences editor opens.
    // The palette was copied during import, so a read fault after that point
    // must not alter, or abort, a later decoration.
    harness.importMock.mockImplementation(() => {
      throw new Error('the bundled default file could not be read');
    });
    const second = harness.configModule.decorateProfileConfig('default', keepingConfig);

    expect(second.colors).toEqual(first.colors);
    expect(second.colors.black).toBe('#123456');
  } finally {
    mock.restore();
  }
});

test.serial('CSS inspection keeps each named profile paired with its config once', async () => {
  const harness = await createWatchHarness();
  try {
    const parsed = makeParsedConfig({});
    harness.setConfig({
      ...parsed,
      config: {
        ...parsed.config,
        defaultProfile: 'default',
        profiles: [
          {name: 'default', config: {css: '.default{}'}},
          {name: 'other', config: {css: '.other{}'}}
        ]
      }
    });
    harness.configModule.setup();
    const ports = createPluginCssPorts({
      config: harness.configModule,
      getModules: () => [],
      notify: () => {},
      onPluginChange: () => {}
    });

    expect(ports.getProfileConfigs().map(({name, config}) => [name, config.css])).toEqual([
      ['default', '.default{}'],
      ['other', '.other{}']
    ]);
  } finally {
    mock.restore();
  }
});

test.serial('a decorator that edits a nested setting in place cannot change the applied configuration', async () => {
  const harness = await createWatchHarness();
  try {
    harness.setConfig(configWithPalette({black: '#123456'}));
    harness.configModule.setup();

    const decorated = harness.configModule.decorateProfileConfig('default', (baseConfig) => {
      // A decorator is plugin code. Editing the map it is handed, rather than
      // returning a new one, is exactly what must not reach applied state.
      baseConfig.colors.red = '#654321';
      return baseConfig;
    });

    // The decorator's own edit still takes effect on the configuration it
    // hands back; only the process-wide applied copy is protected.
    expect(decorated.colors.red).toBe('#654321');
    expect(harness.configModule.getProfileConfig('default').colors.red).toBeUndefined();
  } finally {
    mock.restore();
  }
});

test.serial('production CSS ports inspect raw profiles and runtime decoration completes their palette', async () => {
  const harness = await createWatchHarness();
  try {
    harness.setConfig(configWithPalette({black: '#123456'}));
    harness.configModule.setup();

    const observedRed: Array<string | undefined> = [];
    const loadedPlugin: CssPlugin = {
      decorateConfig(baseConfig) {
        const red = baseConfig.colors.red ?? undefined;
        observedRed.push(red);
        return {
          ...baseConfig,
          css: `${baseConfig.css}${red === undefined ? '.tab_tab{}' : '.ordinary{}'}`
        };
      }
    };
    const loadPlugin = createPluginLoader<CssPlugin>({
      availableExtensions: new Set(['decorateConfig']),
      log: () => {},
      notify: () => {},
      requireModule: <Module>(request: string) => {
        const fixture = request.endsWith('/package.json') ? {version: '1.0.0'} : loadedPlugin;
        // SAFETY: the fixture returns a plugin module or its manifest, matching the loader's request.
        return fixture as Module;
      },
      warn: () => {}
    });
    const modules = loadPlugin(['/local/palette-aware']);
    const plugin = modules[0];
    if (!plugin.decorateConfig) {
      throw new Error('The palette-aware plug-in fixture did not load.');
    }

    const notices: Array<[string, string]> = [];
    const advice = createPluginCssLifecycle(createPluginCssAdvice(createCustomCssAdvisoryReporter()));
    const ports = createPluginCssPorts({
      config: harness.configModule,
      getModules: () => modules,
      notify: (title, body) => notices.push([title, body]),
      onPluginChange: () => {}
    });

    const [{config: rawProfile}] = ports.getProfileConfigs();
    expect(rawProfile.colors.red).toBeUndefined();

    advice.start(ports);

    expect(observedRed).toEqual([undefined]);
    expect(notices).toEqual([
      [
        'Plugin warning: palette-aware',
        'Retired CSS selectors: .tab_tab. See https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.'
      ]
    ]);
    expect(advice.read()).toEqual({kind: 'ready', findings: {'palette-aware': {css: [], retiredHooks: ['tab_tab']}}});

    const runtimeConfig = harness.configModule.decorateProfileConfig('default', plugin.decorateConfig);
    expect(observedRed).toEqual([undefined, undefined]);
    expect(runtimeConfig.css).toContain('.tab_tab{}');
    expect(runtimeConfig.colors).toEqual({...fallbackColors(), black: '#123456'});
  } finally {
    mock.restore();
  }
});
