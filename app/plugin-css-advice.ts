/**
 * @file Inspect plug-in CSS on startup and configuration or module changes.
 * Each profile starts from its own clone. Decorators run in load order and
 * contribute only newly introduced hooks. IPC and remote queries read copies
 * of the last completed inspection without running decorators or notifying.
 */
import type {configOptions} from '@shared/types/config';
import type {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {introducedHooks} from './config/custom-css/retired-style-hooks';
import {hookNames, type CustomCssAdvisory} from './config/custom-css/hook-advice';

export type CssPlugin = {
  _name?: string;
  decorateConfig?(config: configOptions): configOptions;
};

export type Findings = Record<string, {css: string[]; retiredHooks: string[]}>;
export type PluginCssSnapshot = {kind: 'pending'} | {kind: 'ready'; findings: Findings};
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

function inspectProfile(base: configOptions, modules: readonly CssPlugin[], ports: PluginCssPorts, result: Inspection) {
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

function inspectPlugins(ports: PluginCssPorts) {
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
  warnPlugin: PluginCssPorts['warnPlugin'],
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

type Trigger = 'startup' | 'window' | 'config' | 'plugin';
type Counts = {runs: number; decoratorFailures: number; retiredHooks: number};
export type InspectionRecord = Counts & {trigger: Trigger; durationMs: number};
type Instrumentation = Readonly<{now(): number; record(value: InspectionRecord): void}>;

/** Example: two profiles naming the same retired hook in one theme count once. */
function countHooks(findings: Findings) {
  return Object.values(findings).reduce((sum, finding) => sum + finding.retiredHooks.length, 0);
}

/** Example: read() reports pending, then returns a fresh snapshot after start(ports). */
export function createPluginCssAdvice(
  reporter: ReturnType<typeof createCustomCssAdvisoryReporter>,
  metrics?: Instrumentation
) {
  const counts: Counts = {runs: 0, decoratorFailures: 0, retiredHooks: 0};
  let snapshot: Findings | undefined;
  function read(): PluginCssSnapshot {
    return snapshot ? {kind: 'ready', findings: structuredClone(snapshot)} : {kind: 'pending'};
  }
  let started = false;
  function inspect(ports: PluginCssPorts, trigger: Trigger = 'window') {
    const startedAt = metrics?.now() ?? 0;
    const {next, failures} = inspectPlugins(ports);
    for (const [name, error] of failures) ports.reportFailure(name, error);
    deliverChanges(reporter, ports.warnPlugin, snapshot, next);
    snapshot = next;
    counts.runs++;
    counts.decoratorFailures += failures.size;
    counts.retiredHooks += countHooks(next);
    metrics?.record({...counts, trigger, durationMs: metrics.now() - startedAt});
  }
  function start(ports: PluginCssPorts) {
    if (started) throw new Error('Plug-in CSS inspection already started');
    started = true;
    inspect(ports, 'startup');
    ports.onConfigChange(() => inspect(ports, 'config'));
    ports.onPluginChange(() => inspect(ports, 'plugin'));
  }
  return {start, inspect, read};
}
