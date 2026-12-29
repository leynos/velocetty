/**
 * @file Drive app/config.ts through start-up and real debounced configuration reloads.
 *
 * The watch harness replaces Electron, file events and the importer. Production
 * code applies each result, queries the configuration and delivers notifications.
 */
import {expect, mock, test} from 'bun:test';
import {createWatchHarness, makeParsedConfig, settle, type WatchHarness} from '../testUtils/config-watch-harness';

const warning = [
  'Configuration warning',
  'termCSS has no effect. Move its rules to css. See https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.'
];

function configuration(termCSS: string, profileValue = '') {
  const parsed = makeParsedConfig({});
  const profiles = [{name: 'default', config: {termCSS: profileValue}}];
  return {...parsed, config: {...parsed.config, termCSS, profiles}};
}

const warnings = (harness: WatchHarness) =>
  harness.notifyMock.mock.calls.filter(([title]) => title === 'Configuration warning');

async function reload(harness: WatchHarness, root: string, profile = '') {
  harness.setConfig(configuration(root, profile));
  harness.emit({event: 'change', eventPath: '/tmp/config.json5'});
  await settle();
}

for (const [source, root, profile] of [
  ['root', '.term {}', ''],
  ['profile', '', '/* legacy */']
] as const) {
  test.serial(`a ${source} finding warns at start-up and rearms only after all values clear`, async () => {
    const harness = await createWatchHarness();
    try {
      harness.setConfig(configuration(root, profile));
      harness.configModule.setup();
      expect(warnings(harness)).toEqual([warning]);
      expect(harness.configModule.getDeprecatedCSS(configuration('').config)).toEqual([]);
      await reload(harness, root, profile);
      await reload(harness, '', '.other {}');
      expect(warnings(harness)).toEqual([warning]);
      await reload(harness, ' ', '\n');
      expect(warnings(harness)).toEqual([warning]);
      await reload(harness, root, profile);
      expect(warnings(harness)).toEqual([warning, warning]);
      expect(harness.importMock.mock.calls.map(([phase]) => phase)).toEqual([
        'startup',
        'reload',
        'reload',
        'reload',
        'reload'
      ]);
    } finally {
      mock.restore();
    }
  });
}

test.serial('the inert-key warning leaves the existing deprecated-class notification intact', async () => {
  const harness = await createWatchHarness();
  try {
    harness.setConfig(configuration('.x-screen {}'));
    harness.configModule.setup();
    await reload(harness, '.x-screen {}');
    expect(warnings(harness)).toEqual([
      warning,
      ['Configuration warning', 'Your configuration uses some deprecated CSS classes (x-screen)']
    ]);
  } finally {
    mock.restore();
  }
});

test.serial('deprecated CSS queries do not consume a finding introduced on reload', async () => {
  const harness = await createWatchHarness();
  try {
    harness.configModule.setup();
    const config = configuration('/* inert */').config;
    expect(harness.configModule.getDeprecatedCSS({...config, css: '.x-screen {}'})).toEqual(['x-screen']);
    expect(warnings(harness)).toEqual([]);
    await reload(harness, config.termCSS);
    await reload(harness, config.termCSS);
    expect(warnings(harness)).toEqual([warning]);
    expect(harness.importMock.mock.calls.map(([phase]) => phase)).toEqual(['startup', 'reload', 'reload']);
  } finally {
    mock.restore();
  }
});

test.serial('a throwing subscriber cannot suppress or prevent rearming an applied CSS warning', async () => {
  const harness = await createWatchHarness();
  try {
    harness.configModule.setup();
    const subscriber = mock(() => {
      throw new Error('subscriber failure');
    });
    harness.configModule.subscribe(subscriber);
    await reload(harness, '.first {}');
    await reload(harness, '');
    await reload(harness, '.second {}');
    expect(subscriber).toHaveBeenCalledTimes(3);
    expect(warnings(harness)).toEqual([warning, warning]);
  } finally {
    mock.restore();
  }
});

test.serial('saving unchanged retired CSS reloads the configuration without repeating the warning', async () => {
  const harness = await createWatchHarness();
  try {
    const seed = () => {
      const parsed = makeParsedConfig({});
      harness.setConfig({...parsed, config: {...parsed.config, css: '.tab_tab {color:red}'}});
    };
    seed();
    harness.configModule.setup();
    expect(warnings(harness)).toHaveLength(1);
    expect(warnings(harness)[0]?.[1]).toContain('.tab_tab');
    seed();
    harness.emit({event: 'change', eventPath: '/tmp/config.json5'});
    await settle();
    expect(harness.importMock.mock.calls.map(([phase]) => phase)).toEqual(['startup', 'reload']);
    expect(warnings(harness)).toHaveLength(1);
  } finally {
    mock.restore();
  }
});
