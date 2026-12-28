/** @file Stage browser decorators before swapping the renderer hook registry. */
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

const knownErrorNames = new Set([
  'AggregateError',
  'EvalError',
  'Error',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError'
]);

/** Example: an unrecognized error name is reduced to Error before logging. */
export const errorCategory = (error: unknown): string => {
  if (!(error instanceof Error)) return 'UnknownError';
  return knownErrorNames.has(error.name) ? error.name : 'Error';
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

const notifyImportFailure = (entry: RendererDecoratorEntry, error: unknown, notify: DecoratorNotification) => {
  const message = moduleFormatHint(error)
    ? `Plugin ${entry.name} needs a browser-compatible renderer.mjs.`
    : `Plugin ${entry.name} failed to load its renderer.mjs. Check Developer Tools for details.`;
  notify('Plugin load error', message, {error});
  console.warn('Renderer decorator load failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    category: errorCategory(error)
  });
};

const notifyInvalidModule = (entry: RendererDecoratorEntry, notify: DecoratorNotification) => {
  notify(
    'Plugin load error',
    `Plugin ${entry.name} renderer.mjs must export a default decorator object. Check Developer Tools for details.`
  );
  console.warn('Renderer decorator load failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    category: 'invalid-module'
  });
};

/**
 * Imports each browser entry into a staged batch, leaving the active batch alone.
 *
 * @param entries - Browser entries from the main process bootstrap snapshot.
 * @param notify - The renderer notification port for actionable failures.
 * @returns Valid default decorator objects in their configured order.
 *
 * @example
 * ```ts
 * const batch = await stageDecorators(entries, notify);
 * commitDecorators(batch);
 * ```
 */
export async function stageDecorators<Module extends object>(
  entries: readonly RendererDecoratorEntry[],
  notify: DecoratorNotification
): Promise<StagedDecorator<Module>[]> {
  const staged: StagedDecorator<Module>[] = [];

  for (const [index, entry] of entries.entries()) {
    let namespace: unknown;
    try {
      namespace = await import(entry.url);
    } catch (error) {
      notifyImportFailure(entry, error, notify);
      continue;
    }

    if (!isObject(namespace) || !('default' in namespace)) {
      notifyInvalidModule(entry, notify);
      continue;
    }
    const candidate = namespace.default;
    if (!isObject(candidate) || Array.isArray(candidate)) {
      notifyInvalidModule(entry, notify);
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

  return staged;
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
  notify: DecoratorNotification,
  entry: Pick<StagedDecorator<object>, 'name' | 'url'>,
  phase: 'unload' | 'registration',
  error: unknown
): void {
  notify(
    'Plugin load error',
    `Plugin ${entry.name} failed during renderer ${phase}. Check Developer Tools for details.`,
    {error}
  );
  console.warn('Renderer decorator lifecycle failed', {
    plugin: entry.name,
    entryUrl: entryUrlForDiagnostics(entry.url),
    phase,
    category: errorCategory(error)
  });
}
