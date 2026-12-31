/**
 * @file Inspect plug-in CSS on startup and configuration or module changes.
 * Each profile starts from its own clone. Decorators run in load order and
 * contribute only newly introduced hooks. IPC and remote queries read copies
 * of the last completed inspection without running decorators or notifying.
 */
import type {configOptions} from '@shared/types/config';
import type {PluginCssReaderResult} from '@shared/types/common';
import {isObject} from './utils/runtime-guards';
import type {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {introducedHooks} from './config/custom-css/retired-style-hooks';
import {hookNames, type CustomCssAdvisory} from './config/custom-css/hook-advice';

export type CssPlugin = {
  _name?: string;
  decorateConfig?(config: configOptions): configOptions;
};

export type Findings = Record<string, {css: string[]; retiredHooks: string[]}>;
export type PluginCssSnapshot = PluginCssReaderResult<Findings>;
export type CssDecorationSnapshot = Readonly<Pick<configOptions, 'css' | 'termCSS'>>;
export type RuntimeCssDecoration = Readonly<{
  name: string;
  before: CssDecorationSnapshot;
  after: CssDecorationSnapshot;
}>;
export type RendererConfigPreparation = Readonly<{
  profile: string;
  base: CssDecorationSnapshot;
  decorations: readonly RuntimeCssDecoration[];
}>;
type Subscribe = (refresh: () => void) => void;
export type PluginCssPorts = Readonly<{
  getProfileConfigs(): readonly Readonly<{name: string; config: configOptions}>[];
  getModules(): readonly CssPlugin[];
  deprecatedClasses(config: configOptions): string[];
  warnPlugin(advisory: CustomCssAdvisory): void;
  reportFailure(name: string, error: unknown): void;
  onConfigChange: Subscribe;
  onPluginChange: Subscribe;
}>;
export type PluginCssInspectionPorts = Omit<PluginCssPorts, 'onConfigChange' | 'onPluginChange'>;
export type PluginCssInspectionResult = Readonly<{decoratorFailures: number; retiredHooks: number}>;

type Inspection = {
  findings: Map<string, {css: Set<string>; hooks: Set<string>}>;
  failures: Map<string, unknown>;
};

function addFindings(result: Inspection, name: string, legacy: string[], hooks: string[]) {
  const found = result.findings.get(name) ?? {css: new Set<string>(), hooks: new Set<string>()};
  for (const css of legacy) found.css.add(css);
  for (const hook of hooks) found.hooks.add(hook);
  result.findings.set(name, found);
}

function requireDecoration(candidate: configOptions) {
  if (!isObject(candidate)) throw new TypeError('Invalid decoration');
  return candidate;
}

function inspectProfile(
  base: configOptions,
  modules: readonly CssPlugin[],
  ports: PluginCssInspectionPorts,
  result: Inspection
) {
  let current = structuredClone(base);
  const inherited = new Set(hookNames(base.css));
  const baseLegacy = ports.deprecatedClasses(base);
  for (const plugin of modules) {
    const name = plugin._name;
    if (!name || !plugin.decorateConfig) continue;
    try {
      // Capture before calling a decorator that may mutate its argument.
      const before = current.css;
      const previousLegacy = ports.deprecatedClasses(current);
      let decorated = current;
      try {
        decorated = requireDecoration(plugin.decorateConfig(current));
      } catch (error) {
        result.failures.set(name, error);
        if (before === current.css) continue;
      }
      const legacy = ports
        .deprecatedClasses(decorated)
        .filter((item) => !previousLegacy.includes(item) || baseLegacy.includes(item));
      const hooks = introducedHooks(before, decorated.css).filter((hook) => !inherited.has(hook));
      addFindings(result, name, legacy, hooks);
      current = decorated;
    } catch (error) {
      result.failures.set(name, error);
    }
  }
}

function inspectPlugins(ports: PluginCssInspectionPorts) {
  const failures = new Map<string, unknown>();
  const profiles = new Map<string, Inspection['findings']>();
  const modules = ports.getModules().filter((plugin) => plugin.decorateConfig);
  const loaded = new Set(modules.map((plugin) => plugin._name));
  if (modules.length === 0) return {profiles, failures, loaded};
  for (const {name, config: base} of ports.getProfileConfigs()) {
    const profile: Inspection = {findings: new Map(), failures};
    inspectProfile(base, modules, ports, profile);
    profiles.set(name, profile.findings);
  }
  return {profiles, failures, loaded};
}

function deliverChanges(
  {reportPluginHooks, forgetPlugin}: ReturnType<typeof createCustomCssAdvisoryReporter>,
  warnPlugin: PluginCssInspectionPorts['warnPlugin'],
  previous: Findings | undefined,
  next: Findings
) {
  for (const [name, finding] of Object.entries(next)) {
    const warning = reportPluginHooks(name, finding.retiredHooks);
    if (warning) warnPlugin(warning);
  }
  // Unloading or clearing a finding rearms its warning.
  const removed = Object.keys(previous ?? {}).filter((name) => !Object.hasOwn(next, name));
  for (const name of removed) forgetPlugin(name);
}

/** Example: count the retired hooks in a completed advice snapshot. */
function countHooks(findings: Findings) {
  return Object.values(findings).reduce((sum, finding) => sum + finding.retiredHooks.length, 0);
}

function runtimeHookFindings(preparation: RendererConfigPreparation) {
  const inherited = new Set(hookNames(preparation.base.css));
  const findings = new Map<string, Set<string>>();
  for (const {name, before, after} of preparation.decorations) {
    const hooks = introducedHooks(before.css, after.css).filter((hook) => !inherited.has(hook));
    const found = findings.get(name) ?? new Set<string>();
    for (const hook of hooks) found.add(hook);
    findings.set(name, found);
  }
  return findings;
}

type ProfileHooks = ReturnType<typeof runtimeHookFindings>;

type ProfileInspections = ReturnType<typeof inspectPlugins>['profiles'];

/** A delivered empty set overrides the inspection for that decorator alone. */
function reconcileProfiles(inspected: ProfileInspections, delivered: ReadonlyMap<string, ProfileHooks>): Findings {
  const combined: Inspection = {findings: new Map(), failures: new Map()};
  for (const [profile, findings] of inspected) {
    const runtime = delivered.get(profile);
    for (const [name, {css, hooks}] of findings) {
      addFindings(combined, name, [...css], [...(runtime?.get(name) ?? hooks)]);
    }
  }
  for (const profile of delivered.values()) {
    for (const [name, hooks] of profile) addFindings(combined, name, [], [...hooks]);
  }
  return snapshotOf(combined);
}

function snapshotOf(combined: Inspection): Findings {
  const next = new Map<string, Findings[string]>();
  for (const [name, {css, hooks}] of combined.findings) {
    if (css.size > 0 || hooks.size > 0) next.set(name, {css: [...css], retiredHooks: [...hooks].toSorted()});
  }
  return Object.fromEntries(next);
}

function pruneDeliveries(
  profiles: Map<string, ProfileHooks>,
  inspection: ProfileInspections,
  loaded: ReadonlySet<string | undefined>
) {
  for (const [profile, delivered] of profiles) {
    if (inspection.has(profile)) removeUnloadedPlugins(delivered, loaded);
    else profiles.delete(profile);
  }
}

function removeUnloadedPlugins(delivered: ProfileHooks, loaded: ReadonlySet<string | undefined>) {
  for (const name of delivered.keys()) {
    if (!loaded.has(name)) delivered.delete(name);
  }
}

function createDelivery(reporter: ReturnType<typeof createCustomCssAdvisoryReporter>) {
  let snapshot: Findings | undefined;
  function read(): PluginCssSnapshot {
    return snapshot ? {kind: 'ready', findings: structuredClone(snapshot)} : {kind: 'pending'};
  }
  function publish(next: Findings, warn: PluginCssInspectionPorts['warnPlugin']) {
    const previous = snapshot;
    snapshot = next;
    deliverChanges(reporter, warn, previous, next);
  }
  return {read, publish};
}

/** Example: read() reports pending, then returns a fresh snapshot after inspect(ports). */
export function createPluginCssAdvice(reporter: ReturnType<typeof createCustomCssAdvisoryReporter>) {
  const {read, publish} = createDelivery(reporter);
  // Inspection and delivery share one lifetime. Prune removed profiles before
  // merging each snapshot so a later reload cannot revive stale observations.
  let inspection: ProfileInspections = new Map();
  const profiles = new Map<string, ProfileHooks>();
  function inspect(ports: PluginCssInspectionPorts): PluginCssInspectionResult {
    const {profiles: inspected, failures, loaded} = inspectPlugins(ports);
    inspection = inspected;
    pruneDeliveries(profiles, inspection, loaded);
    const next = reconcileProfiles(inspection, profiles);
    for (const [name, error] of failures) ports.reportFailure(name, error);
    publish(next, ports.warnPlugin);
    return {decoratorFailures: failures.size, retiredHooks: countHooks(next)};
  }
  function reportRuntimeDecorations(ports: PluginCssInspectionPorts, preparation: RendererConfigPreparation) {
    // Windows may outlive their profiles. Include their fallback advice only in this snapshot.
    const {profile} = preparation;
    const configured = inspection.has(profile) || ports.getProfileConfigs().some(({name}) => name === profile);
    const delivered = configured ? profiles : new Map(profiles);
    delivered.set(profile, runtimeHookFindings(preparation));
    const next = reconcileProfiles(inspection, delivered);
    publish(next, ports.warnPlugin);
    return countHooks(next);
  }
  return {inspect, read, reportRuntimeDecorations};
}

export type PluginCssAdvice = ReturnType<typeof createPluginCssAdvice>;
