/**
 * @file Inspect plug-in CSS on startup and configuration or module changes.
 * Each profile starts from its own clone. Decorators run in load order and
 * contribute only newly introduced hooks. IPC and remote queries read copies
 * of the last completed inspection without running decorators or notifying.
 */
import type {configOptions} from '@shared/types/config';
import type {PluginCssReaderResult} from '@shared/types/common';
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
  getConfigs(): readonly configOptions[];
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
      const decorated = plugin.decorateConfig(current);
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
  const result: Inspection = {findings: new Map(), failures: new Map()};
  const modules = ports.getModules().filter((plugin) => plugin.decorateConfig);
  if (modules.length === 0) return {next: {}, failures: result.failures};
  for (const base of ports.getConfigs()) inspectProfile(base, modules, ports, result);
  const next = new Map<string, Findings[string]>();
  for (const [name, {css, hooks}] of result.findings) {
    if (css.size > 0 || hooks.size > 0) next.set(name, {css: [...css], retiredHooks: [...hooks].toSorted()});
  }
  return {next: Object.fromEntries(next), failures: result.failures};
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
    if (hooks.length === 0) continue;
    const found = findings.get(name) ?? new Set<string>();
    for (const hook of hooks) found.add(hook);
    findings.set(name, found);
  }
  return findings;
}

type ProfileHooks = ReturnType<typeof runtimeHookFindings>;

/** Combine the last inspection with each profile's most recent delivery. */
function mergeRuntimeFindings(inspection: Findings, profiles: Iterable<ProfileHooks>): Findings {
  const next = new Map(Object.entries(inspection));
  for (const profile of profiles) {
    for (const [name, found] of profile) {
      const existing = next.get(name) ?? {css: [], retiredHooks: []};
      const hooks = new Set([...existing.retiredHooks, ...found]);
      next.set(name, {css: existing.css, retiredHooks: [...hooks].toSorted()});
    }
  }
  return Object.fromEntries(next);
}

/** Example: read() reports pending, then returns a fresh snapshot after inspect(ports). */
export function createPluginCssAdvice(reporter: ReturnType<typeof createCustomCssAdvisoryReporter>) {
  let snapshot: Findings | undefined;
  let inspection: Findings = {};
  const profiles = new Map<string, ProfileHooks>();
  function read(): PluginCssSnapshot {
    return snapshot ? {kind: 'ready', findings: structuredClone(snapshot)} : {kind: 'pending'};
  }
  function inspect(ports: PluginCssInspectionPorts): PluginCssInspectionResult {
    const {next, failures} = inspectPlugins(ports);
    for (const [name, error] of failures) ports.reportFailure(name, error);
    deliverChanges(reporter, ports.warnPlugin, snapshot, next);
    profiles.clear();
    inspection = next;
    snapshot = next;
    return {decoratorFailures: failures.size, retiredHooks: countHooks(next)};
  }
  function reportRuntimeDecorations(ports: PluginCssInspectionPorts, preparation: RendererConfigPreparation) {
    profiles.set(preparation.profile, runtimeHookFindings(preparation));
    const next = mergeRuntimeFindings(inspection, profiles.values());
    deliverChanges(reporter, ports.warnPlugin, snapshot, next);
    snapshot = next;
  }
  return {inspect, read, reportRuntimeDecorations};
}

export type PluginCssAdvice = ReturnType<typeof createPluginCssAdvice>;
