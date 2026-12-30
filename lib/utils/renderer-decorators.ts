/**
 * @file Stage renderer decorators and report bounded lifecycle failures.
 * plugins.ts supplies the module loader, counters and warning sink at the
 * renderer boundary so staging does not depend on hidden module state.
 */
import type {DecoratorCounterPort} from './renderer-diagnostics';
import {isObject} from '@shared/types/guards';

export type RendererDecoratorEntry = Readonly<{
  readonly name: string;
  readonly version: string | null;
  readonly url: string;
}>;

export type StagedDecorator<Module extends object = object> = Readonly<{
  readonly mod: Module;
  readonly name: string;
  readonly ordinal: number;
  readonly url: string;
  readonly version: string | null;
}>;

type DecoratorNotification = (title: string, body: string, details?: Readonly<{error?: unknown}>) => void;
export type DecoratorWarningSink = (...data: Parameters<typeof console.warn>) => void;
export type DecoratorFailurePorts = Readonly<{counters: DecoratorCounterPort; warn: DecoratorWarningSink}>;
export type RendererDecoratorModuleNamespace = object;
export type RendererDecoratorModuleLoader = (
  entry: RendererDecoratorEntry
) => Promise<RendererDecoratorModuleNamespace>;
export type DecoratorLoadPorts = DecoratorFailurePorts & Readonly<{loadModule: RendererDecoratorModuleLoader}>;

let nextImportId = 0;

/** Example: loadDecoratorModule(entry) loads a fresh copy of the validated browser module. */
export const loadDecoratorModule: RendererDecoratorModuleLoader = (source) => {
  const url = new URL(source.url);
  // ESM caches modules by URL, while View > Reload must observe the edited entry.
  url.searchParams.set('velocettyReload', String(++nextImportId));
  const entry = {...source, url: url.href};
  return import(entry.url);
};

const entryUrlForDiagnostics = (url: string): string => {
  try {
    return `${new URL(url).protocol}…/renderer.mjs`;
  } catch {
    return 'invalid renderer URL';
  }
};

const moduleFormatHint = (error: unknown): boolean => {
  if (!(error instanceof SyntaxError)) return false;
  return /Cannot use import statement outside a module|does not provide an export named|Unexpected token ['"](?:export|import)/i.test(
    error.message
  );
};

const notifyImportFailure = (
  entry: RendererDecoratorEntry,
  error: unknown,
  notify: DecoratorNotification,
  ports: DecoratorFailurePorts
) => {
  const message = moduleFormatHint(error)
    ? `Plugin ${entry.name} needs a browser-compatible renderer.mjs.`
    : `Plugin ${entry.name} failed to load its renderer.mjs. Check Developer Tools for details.`;
  notify('Plugin load error', message, {error});
  ports.warn('Renderer decorator load failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    ...ports.counters.record('load', error)
  });
};

const notifyInvalidModule = (
  entry: RendererDecoratorEntry,
  notify: DecoratorNotification,
  ports: DecoratorFailurePorts
) => {
  notify(
    'Plugin load error',
    `Plugin ${entry.name} renderer.mjs must export a default decorator object. Check Developer Tools for details.`
  );
  ports.warn('Renderer decorator load failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    ...ports.counters.record('load', 'invalid-module')
  });
};

/**
 * Imports each browser entry into a staged batch, leaving the active batch alone.
 *
 * @param entries - Browser entries from the main process bootstrap snapshot.
 * @param notify - The renderer notification port for actionable failures.
 * @param ports - The injected module loader and bounded diagnostics sinks.
 * @param active - Previously loaded modules eligible for reuse if the same entry fails.
 * @returns Valid default decorator objects in the new snapshot's configured order.
 *
 * @example
 * ```ts
 * const batch = await stageDecorators(entries, notify, ports);
 * commitDecorators(batch);
 * ```
 */
export async function stageDecorators<Module extends object>(
  entries: readonly RendererDecoratorEntry[],
  notify: DecoratorNotification,
  ports: DecoratorLoadPorts,
  active: readonly StagedDecorator<Module>[] = []
): Promise<StagedDecorator<Module>[]> {
  const staged: StagedDecorator<Module>[] = [];

  for (const [index, entry] of entries.entries()) {
    let namespace: RendererDecoratorModuleNamespace;
    try {
      namespace = await ports.loadModule(entry);
    } catch (error) {
      notifyImportFailure(entry, error, notify, ports);
      continue;
    }

    if (!('default' in namespace)) {
      notifyInvalidModule(entry, notify, ports);
      continue;
    }
    const candidate = namespace.default;
    if (!isObject(candidate) || Array.isArray(candidate)) {
      notifyInvalidModule(entry, notify, ports);
      continue;
    }

    // SAFETY: The runtime guard proved that the module's default export is an object.
    staged.push({
      mod: candidate as Module,
      name: entry.name,
      ordinal: index + 1,
      url: entry.url,
      version: entry.version
    });
  }

  return reconcileDecorators(entries, staged, active);
}

/** For example, retain a failed theme at its new position only if its URL still matches. */
function reconcileDecorators<Module extends object>(
  entries: readonly RendererDecoratorEntry[],
  staged: StagedDecorator<Module>[],
  active: readonly StagedDecorator<Module>[]
): StagedDecorator<Module>[] {
  if (active.length === 0 || staged.length === entries.length) return staged;

  // A failed import must never keep an unrelated or disabled decorator alive.
  // Reuse only the exact configured entry, retaining its actual loaded version.
  const loaded = new Map(staged.map((item) => [item.ordinal, item]));
  return entries.flatMap(({name, url}, index) => {
    const ordinal = index + 1;
    const fresh = loaded.get(ordinal);
    if (fresh) return [fresh];
    const previous = active.find((item) => item.name === name && item.url === url);
    return previous ? [{...previous, ordinal}] : [];
  });
}

/**
 * Runs reloads in request order so concurrent requests cannot commit out of order.
 *
 * @param operation - One complete stage-and-commit operation.
 * @returns A function that queues each operation after the prior operation settles.
 *
 * @example
 * ```ts
 * const reload = serialDecoratorLoader(async () => commit(await stage()));
 * await reload();
 * ```
 */
export function serialDecoratorLoader<Arguments extends unknown[], Result>(
  operation: (...args: Arguments) => Promise<Result>
): (...args: Arguments) => Promise<Result> {
  let pending: Promise<void> = Promise.resolve();

  return (...args) => {
    const result = pending.then(() => operation(...args));
    pending = result.then(
      () => {},
      () => {}
    );
    return result;
  };
}

/** Reports a renderer lifecycle failure with its original error for diagnostics. */
export function reportDecoratorFailure(
  {
    entry,
    phase,
    error
  }: Readonly<{
    entry: Pick<StagedDecorator<object>, 'name' | 'url'>;
    phase: 'unload' | 'registration';
    error: unknown;
  }>,
  ports: DecoratorFailurePorts & Readonly<{notify: DecoratorNotification}>
): void {
  ports.notify(
    'Plugin load error',
    `Plugin ${entry.name} failed during renderer ${phase}. Check Developer Tools for details.`,
    {error}
  );
  ports.warn('Renderer decorator lifecycle failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    phase,
    ...ports.counters.record(phase, error)
  });
}
