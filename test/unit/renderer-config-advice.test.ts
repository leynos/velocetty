/** @file Check profile-specific CSS delivery, warning replacement, observer failures,
 * redacted metrics and subscription disposal across renderer reloads. */
import {EventEmitter} from 'node:events';
import {subscribeToConfig} from '../../lib/utils/config-subscription';
import {deliverProfile, getElectronRemoteApi} from '../../lib/utils/remote-plugins';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';
import {expect, test} from 'bun:test';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {createPluginCssAdvice, type CssPlugin, type RendererConfigPreparation} from '../../app/plugin-css-advice';
import {
  createPluginCssReaders,
  createRendererConfigCommand,
  requirePluginCssSnapshot
} from '../../app/plugin-css-composition';
import {pluginCssNotifications} from '../../app/plugin-css-ports';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

test('runtime decoration reports a stateful result without losing other-profile hooks', () => {
  let includeRetiredHook = false;
  let calls = 0;
  const plugin: CssPlugin = {
    _name: 'stateful',
    decorateConfig(config) {
      calls++;
      return {...config, css: `${config.css}${includeRetiredHook ? '.tab_tab{}' : ''}`};
    }
  };
  const profileTheme: CssPlugin = {
    _name: 'profile-theme',
    decorateConfig(config) {
      return {...config, css: `${config.css}${config.css.includes('/* secondary */') ? '.new_tab{}' : ''}`};
    }
  };
  const base = makeParsedConfig({}).config;
  const notices: string[][] = [];
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const ports = {
    getProfileConfigs: () => [
      {name: 'default', config: base},
      {name: 'other', config: {...base, css: `${base.css}/* secondary */`}}
    ],
    getModules: () => [plugin, profileTheme],
    deprecatedClasses: () => [],
    ...pluginCssNotifications((title, body) => notices.push([title, body]))
  };
  advice.inspect(ports);
  const getDeprecatedConfig = requirePluginCssSnapshot(advice.read);
  const reportRuntimeDecorations = (input: RendererConfigPreparation) => advice.reportRuntimeDecorations(ports, input);
  const original = getDeprecatedConfig();
  expect(original).toEqual({'profile-theme': {css: [], retiredHooks: ['new_tab']}});
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: profile-theme']);

  includeRetiredHook = true;
  const before = {css: base.css, termCSS: base.termCSS};
  const after = plugin.decorateConfig?.(structuredClone(base));
  if (!after) throw new Error('Expected the stateful decorator to return a config');
  const active = {name: 'stateful', before, after: {css: after.css, termCSS: after.termCSS}};
  reportRuntimeDecorations({profile: 'default', base: before, decorations: [active]});

  expect(calls).toBe(3);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: profile-theme', 'Plugin warning: stateful']);
  const firstCachedRead = getDeprecatedConfig();
  const secondCachedRead = getDeprecatedConfig();
  const expected = {
    'profile-theme': {css: [], retiredHooks: ['new_tab']},
    stateful: {css: [], retiredHooks: ['tab_tab']}
  };
  expect(firstCachedRead).toEqual(expected);
  expect(secondCachedRead).toEqual(expected);
  expect(notices).toHaveLength(2);

  const cleared = {...active, after: before};
  reportRuntimeDecorations({profile: 'other', base: before, decorations: [active]});
  reportRuntimeDecorations({profile: 'default', base: before, decorations: [cleared]});
  const stillActive = getDeprecatedConfig();
  expect(stillActive).toEqual(expected);
  reportRuntimeDecorations({profile: 'other', base: before, decorations: [cleared]});
  const afterClear = getDeprecatedConfig();
  expect(afterClear).toEqual(original);
  // An old window still receives fallback advice without retaining its removed profile.
  reportRuntimeDecorations({profile: 'removed', base: before, decorations: [active]});
  expect(getDeprecatedConfig()).toEqual(expected);
  reportRuntimeDecorations({profile: 'unknown', base: before, decorations: [cleared]});
  expect(getDeprecatedConfig()).toEqual(original);
  reportRuntimeDecorations({profile: 'default', base: before, decorations: [active]});
  expect(notices).toHaveLength(4);
});

test('delivery replaces inspection for its profile and survives inspection of a second window', () => {
  const base = makeParsedConfig({}).config;
  let active = true;
  const plugin = {
    _name: 'theme',
    decorateConfig: (config: typeof base) => ({...config, css: active ? '.tab_tab{}' : ''})
  };
  const modules: CssPlugin[] = [plugin, {_name: 'other', decorateConfig: (config) => config}];
  const notices: string[] = [];
  const ports = {
    getProfileConfigs: () => [{name: 'default', config: base}],
    getModules: () => modules,
    deprecatedClasses: () => [],
    ...pluginCssNotifications((title) => notices.push(title))
  };
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const read = requirePluginCssSnapshot(advice.read);
  const deliver = () => {
    advice.reportRuntimeDecorations(ports, {
      profile: 'default',
      base,
      decorations: [{name: 'theme', before: base, after: plugin.decorateConfig(base)}]
    });
  };

  advice.inspect(ports);
  const original = read();
  expect(original).toEqual({theme: {css: [], retiredHooks: ['tab_tab']}});
  active = false;
  deliver();
  const cleared = read();
  expect(cleared).toEqual({});
  active = true;
  deliver();
  expect(notices).toEqual(['Plugin warning: theme', 'Plugin warning: theme']);
  active = false;
  advice.inspect(ports);
  expect(read()).toEqual(original);
  modules.shift();
  advice.inspect(ports);
  expect(read()).toEqual({});
});

test('renderer loads and reloads the prepared CSS without reading the cached query', async () => {
  const warnings: unknown[] = [];
  const base = makeParsedConfig({}).config;
  const delivered: string[] = [];
  const changes = new Set<() => void>();
  let preparations = 0;
  const notices: string[] = [];
  const command = createRendererConfigCommand(
    (profile) => ({
      config: {
        ...base,
        css: 'delivery-' + ++preparations,
        bell: 'SOUND',
        bellSoundURL: preparations === 2 ? null : 'test.wav'
      },
      observation: {profile, base, decorations: []}
    }),
    (details) => {
      warnings.push(details);
      if (warnings.length === 1) throw new Error('unavailable diagnostic sink');
    }
  );
  command.bindRendererConfigObserver(({profile}) => {
    notices.push(profile);
    throw new Error('unavailable notification sink');
  });
  const dispose = initializeRendererConfig({
    actions: {
      loadConfig(config) {
        delivered.push('load ' + config.css);
        return loadConfig(config);
      },
      reloadConfig(config) {
        delivered.push('reload ' + config.css);
        return reloadConfig(config);
      }
    },
    config: {
      getConfig: () => {
        throw new Error('Unexpected renderer query');
      },
      deliverRendererConfig: () => command.deliverRendererConfig('default'),
      subscribe(listener) {
        changes.add(listener);
        return () => changes.delete(listener);
      }
    },
    getBase64FileData: async () => null,
    store: {
      dispatch: () => {},
      getState: () => ({ui: {bellSound: null}, settingsTab: {isActive: false}})
    }
  });
  const [pluginChange] = changes;
  pluginChange();
  pluginChange();
  await new Promise<void>((resolve) => setImmediate(resolve));
  dispose();
  pluginChange(); // A listener may already have been copied into the current event dispatch.
  expect(changes.size).toBe(0);
  const diagnostic = {operation: 'renderer-config-delivery', category: 'observer-failure'};
  expect(warnings).toEqual([diagnostic, diagnostic, diagnostic]);
  expect(notices).toEqual(['default', 'default', 'default']);
  expect(delivered).toEqual(['load delivery-1', 'reload delivery-2', 'reload delivery-3']);
});

test('inherited retired hooks belong to the base configuration even if repeated on delivery', () => {
  const base = {...makeParsedConfig({}).config, css: '.tab_tab{}'};
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const ports = {
    getProfileConfigs: () => [{name: 'default', config: base}],
    getModules: () => [{decorateConfig: () => base}],
    deprecatedClasses: () => [],
    ...pluginCssNotifications(() => {
      throw new Error('Unexpected warning');
    })
  };
  advice.inspect(ports);
  advice.reportRuntimeDecorations(ports, {
    profile: 'default',
    base,
    decorations: [{name: 'theme', before: base, after: {...base, css: '.tab_tab{} .tab_tab{color:red}'}}]
  });
  expect(advice.read()).toEqual({kind: 'ready', findings: {}});
});

const actions = fc.record({
  kind: fc.constantFrom<Step['kind']>('inspect', 'deliver', 'remove', 'unload'),
  profile: fc.constantFrom('default', 'other'),
  active: fc.boolean()
});

type Step = Readonly<{
  kind: 'inspect' | 'deliver' | 'remove' | 'unload';
  profile: string;
  active: boolean;
}>;
const profileNames = ['default', 'other'];

function nextState(previous: Map<string, boolean>, {kind, profile, active}: Step) {
  if (kind === 'unload') return new Map<string, boolean>();
  if (kind === 'deliver') previous.set(profile, active);
  if (kind === 'remove') previous.delete(profile);
  return previous;
}

function deliveryModel() {
  let delivered = new Map<string, boolean>();
  let baseline: string[] = [];
  let warned = false;
  let count = 0;
  return (step: Step) => {
    delivered = nextState(delivered, step);
    if (step.kind !== 'deliver') baseline = inspectedProfiles(step).filter(() => step.active);
    const visible = [...delivered.values()].includes(true) || baseline.some((name) => !delivered.has(name));
    if (visible && !warned) count++;
    warned = visible;
    return {visible, count};
  };
}

function inspectedProfiles({kind, profile}: Step) {
  if (kind === 'unload') return [];
  return profileNames.filter((name) => kind !== 'remove' || name !== profile);
}

function deliveryTrial() {
  const base = {...makeParsedConfig({}).config, css: ''};
  const decorated = {...base, css: '.tab_tab{}'};
  const notices: string[] = [];
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const read = requirePluginCssSnapshot(advice.read);
  const expected = deliveryModel();
  return (step: Step) => {
    const {kind, profile, active} = step;
    const names = kind === 'remove' ? profileNames.filter((name) => name !== profile) : profileNames;
    const after = active ? decorated : base;
    const ports = {
      getProfileConfigs: () => names.map((name) => ({name, config: base})),
      getModules: () => (kind === 'unload' ? [] : [{_name: 'theme', decorateConfig: () => after}]),
      deprecatedClasses: () => [],
      ...pluginCssNotifications((title) => notices.push(title))
    };
    if (kind === 'deliver') {
      advice.reportRuntimeDecorations(ports, {profile, base, decorations: [{name: 'theme', before: base, after}]});
    } else {
      advice.inspect(ports);
    }
    const {visible, count} = expected(step);
    const snapshot: ReturnType<typeof read> = visible ? {theme: {css: [], retiredHooks: ['tab_tab']}} : {};
    const first = read();
    const second = read();
    expect(first).toEqual(snapshot);
    expect(second).toEqual(snapshot);
    expect(notices).toHaveLength(count);
  };
}

test('delivery and inspection sequences preserve the latest profile result and notify only on changes', () => {
  fc.assert(
    fc.property(fc.array(actions, {minLength: 1, maxLength: 24}), (steps) => {
      const run = deliveryTrial();
      for (const step of steps) run(step);
    }),
    {seed: 294, numRuns: fastCheckRunCount()}
  );
});

test('renderer preparation binds once and uses the caller-supplied profile for each delivery', () => {
  const base = makeParsedConfig({}).config;
  const config = {...base, css: '.tab_tab{}'};
  const observations: RendererConfigPreparation[] = [];
  const decorations = [{name: 'theme', before: base, after: config}];
  const {deliverRendererConfig, bindRendererConfigObserver} = createRendererConfigCommand(
    (profile) => ({
      config,
      observation: {profile, base, decorations}
    }),
    () => {
      throw new Error('Unexpected diagnostic');
    }
  );
  expect(() => deliverRendererConfig('default')).toThrow('Renderer config observer is not bound');
  bindRendererConfigObserver((value) => observations.push(value));
  expect(() => bindRendererConfigObserver(() => {})).toThrow('Renderer config observer already bound');
  const delivered = deliverRendererConfig('default');
  expect(delivered).toBe(config);
  expect(deliverRendererConfig('work')).toBe(config);
  expect(observations).toEqual(['default', 'work'].map((profile) => ({profile, base, decorations})));
});

const remoteStub = () => null;

test('the running app owns the delivery command and receives the requested profile', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const plugins = {};
  const remote = {app: {plugins}, getGlobal: remoteStub, getCurrentWindow: remoteStub, require: remoteStub};
  try {
    Object.defineProperty(globalThis, 'window', {configurable: true, value: {require: () => remote}});
    expect(() => deliverProfile(getElectronRemoteApi(), 'work')).toThrow('Renderer delivery command unavailable');
    const config = makeParsedConfig({}).config;
    Object.assign(plugins, {deliverRendererConfig: (profile: string) => ({...config, css: profile})});
    expect(deliverProfile(getElectronRemoteApi(), 'work').css).toBe('work');
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('delivery metrics count the published hooks and failures without including private values', () => {
  let clock = 0;
  const records: unknown[] = [];
  const {reportRuntimeDecorations} = createPluginCssReaders({
    reporter: createCustomCssAdvisoryReporter(),
    now: () => clock++,
    record: () => {}
  });
  const base = makeParsedConfig({}).config;
  const ports = {
    getProfileConfigs: () => [{name: 'default', config: base}],
    getModules: () => [],
    deprecatedClasses: () => [],
    reportFailure: () => {},
    warnPlugin: () => {}
  };
  const deliver = (name: string, warnPlugin: () => void) => {
    const decoration = {name, before: base, after: {...base, css: '.tab_tab{}'}};
    reportRuntimeDecorations({...ports, warnPlugin}, {profile: 'private', base, decorations: [decoration]}, (event) =>
      records.push(event)
    );
  };
  deliver('private theme', ports.warnPlugin);
  expect(() =>
    deliver('other theme', () => {
      throw new Error('private message');
    })
  ).toThrow('private message');
  expect(records).toEqual([
    {trigger: 'renderer', runs: 1, failures: 0, retiredHooks: 1, durationMs: 1},
    {trigger: 'renderer', runs: 2, failures: 1, retiredHooks: 1, durationMs: 1}
  ]);
});

test('disposing a renderer removes both event listeners while other subscriptions stay live', () => {
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron IPC uses EventEmitter listener semantics.
  const ipc = new EventEmitter();
  const calls: string[] = [];
  const dispose = subscribeToConfig(ipc, () => calls.push('disposed'));
  const stop = subscribeToConfig(ipc, () => calls.push('live'));
  for (const event of ['config change', 'plugins change']) ipc.emit(event);
  dispose();
  for (const event of ['plugins change', 'config change']) ipc.emit(event);
  expect(calls).toEqual(['disposed', 'live', 'disposed', 'live', 'live', 'live']);
  stop();
  expect(ipc.eventNames()).toEqual([]);
});
