# Developers' guide

## Module header

- Purpose: Summarize local development practices and validation commands for
  the Velocetty repository.
- Invariants: Keep Makefile targets and validation steps aligned with
  Continuous Integration (CI) and tooling changes.
- Cross-links:
  - [Testing with Bun](testing-with-bun.md)
  - [ADR 001](adrs/adr-0001-replace-ava-with-bun-test.md)
  - [ADR 002](adrs/adr-0002-replace-webpack-babel-with-esbuild.md)
  - [Roadmap](roadmap.md)

This guide captures the development practices specific to the Velocetty
repository. It is intentionally concise and focused on the steps developers
must follow locally.

## Tooling expectations

- Use Bun for JavaScript and TypeScript scripts.
- Prefer Makefile targets for validation commands.
- Use `tsgo` (`@typescript/native-preview`) for TypeScript compilation and
  type-checking tasks.
- Use `build/esbuild/build.ts` as the canonical JavaScript bundling entrypoint
  for renderer, CLI, and app copy artefacts.
- Keep documentation wrapped to 80 columns and code blocks to 120 columns.

## Spelling gate

Run `make spelling` to enforce en-GB-oxendict spelling in tracked Markdown and
the shared phrase policy across eligible tracked text. It runs the pinned
`typos-config-builder gate`, whose own pinned Typos release checks against the
regenerated `typos.toml`. Bump the pin by changing
`TYPOS_CONFIG_BUILDER_VERSION` in the `Makefile`.

The tracked configuration is built from the shared estate dictionary and the
narrow `typos.local.toml` overlay; `make spelling` regenerates it on every run,
so commit the result after an intentional policy change. The pinned builder
refreshes the untracked local cache only when the authoritative dictionary is
newer, so an already populated cache remains usable offline.

Do not edit `typos.toml` directly. Preserve public APIs, serialized schema
keys, CSS syntax, upstream action inputs, dependency names and formal product
terms through narrow local policy. Keep quoted identifiers in inline code or
fenced blocks. The exact phrase gate rejects the hyphenated variant in favour of
`handwritten`, including in hidden tracked source.

`make nixie` validates the repository's Mermaid diagrams. Continuous
Integration installs Nixie 1.1.0 and its Merman 0.7.0 dependency on the Linux
build leg without changing the product's cross-platform toolchain matrix.

## CSS modules conventions

- `lib/containers/hyper.tsx` sets `--notification-font` on `#hyper` from
  `uiFontFamily`. In `lib/components/notifications.module.css`, use
  `var(--notification-font, inherit)` for the indicator so it follows the
  configured interface font.
- `sharesTerminalTitleRow(tabs, onMac)` takes the ordered tab descriptors and
  a macOS flag. With one active terminal and Settings open, Linux and Windows
  share the title row between the tabs and window controls. Keep the first
  terminal row clickable without resizing the terminal when switching tabs.
- Import local classes with typed CSS modules from component directories:
  `import * as styles from './<name>.module.css';`
- Use `styles.<className>` through `className={styles.value}` and keep dynamic
  class composition in JS/TS; avoid ad hoc string concatenation across
  unrelated modules.
- Prefer static imports for `.module.css` inside the renderer pipeline, and
  keep them co-located with the component that owns the styles.
- Keep the Tailwind v4 entry point in `lib/tailwind.css`. Its
  `@import "tailwindcss";` loads the framework. The build reads
  `postcss.config.mjs` to load `@tailwindcss/postcss`.
- In esbuild, keep renderer loaders split between
  `'.module.css': 'local-css'` and `'.css': 'css'`, and ensure `plugins`
  compose PostCSS transforms before CSS module scoping so shared token imports
  remain stable. The renderer build awaits the PostCSS handler and restores
  `local-css` after it transforms a CSS Module; otherwise the generated class
  map disappears from JavaScript imports.
- Tailwind v4 runs through `@tailwindcss/postcss`. A CSS Module using `@apply`
  must begin with `@reference "tailwindcss";` so Tailwind can resolve utility
  definitions without emitting a second global stylesheet. Check the emitted
  `dist/app/renderer/bundle.css` for unresolved at-rules before packaging.
- Preserve legacy global selectors only when an upstream plugin path depends on
  them, such as `:global(.tabs_list)` in `tabs.module.css`; document every new
  compatibility class at usage site.
- Centralize reusable token values in component-level custom properties
  (for example `--search-*`, `--tab-*`, `--header-*`) and avoid magic literals
  in `.module.css` declarations.
- Keep `.module.css` scoped styles for component ownership, and use global CSS
  files only for app shell, base resets, and third-party plugin interop.

## Package boundaries

Roadmap item `1.1.1` establishes explicit package boundaries for new
development:

- `frontend/`: frontend package boundary for renderer-facing code.
- `backend/`: backend package boundary for privileged main-process code.
- `shared/`: shared contracts (types, constants, and schemas).

This split is currently an architectural boundary with incremental migration.
Runtime modules still live primarily in `lib/` (frontend) and `app/` (backend).
Treat those folders as the active implementation roots until follow-on
migration work moves modules under `frontend/src` and `backend/src`.

Dependency direction must remain one-way:

- `frontend -> shared`
- `backend -> shared`

`frontend` must not import `backend`, and `backend` must not import `frontend`.

The boundary checker accepts one specific import.

- `lib/components/term.tsx` may import
  `../../app/utils/renderer-utils` to reuse `createRuntimeLatencyMetrics` as
  the single latency-metrics factory. This exception is explicitly allow-listed
  in `scripts/check-package-boundaries.mjs`.

Use shared imports via TypeScript path aliases:

- `@frontend/*`
- `@backend/*`
- `@shared/*`

For `app/` main-process runtime modules compiled into `dist/app/` via `tsgo`,
TypeScript path aliases are type-checking conveniences only. Do not add bare
runtime `@shared/*` value imports in `app/` modules unless the build pipeline
also materializes runtime-resolvable modules under `dist/app/`. Use
`import type` for shared contracts and prefer app-local runtime
adapters/constants for main-process runtime dependencies.

Boundary validation is enforced by `bun run check:boundaries`, which runs as
part of `bun run lint` and therefore `make lint`. That check also rejects a
runtime `@shared/*` import in `app/`, where the alias has no runtime
counterpart. It classifies both `import type {X}` and `import {type X}` as
type-only and accepts them, because `app/tsconfig.build.json` sets
`verbatimModuleSyntax` to `false` and the clause is erased. A mixed clause such
as `import {type X, y}` keeps a runtime import for `y` and is rejected. A
`shared` value that `app/` needs at run time belongs in an app-local adapter, as
`app/utils/runtime-guards.ts` does.

Follow-up hardening tracked in `docs/tracking-issues.md`:

- `BOUNDARY-001`: include CommonJS `require(...)` imports in boundary checks.
- `CONTRACT-001`: make `shared/` schema generation independent of legacy
  `typings/` compatibility re-exports.

## Transport abstraction practice

- All internal Velocetty renderer code (command-layer modules **and**
  component-level UI modules) must use `lib/transport/` adapters instead of
  direct Electron inter-process communication (IPC) imports or `window.rpc`
  calls.
- `window.rpc` remains available as a global for backward-compatible
  plugin API access only; internal Velocetty modules must not depend on it.
- For command execution and renderer event streams, use
  `RendererCommandTransport` from `@shared/types/transport` and `transport` from
  `lib/transport` (barrel module). Do not import the Electron-specific adapter
  directly.
- Keep host-specific IPC details inside `lib/transport` adapters and
  keep command modules only concerned with transport contracts.
- IPC responses are validated at the transport boundary via zod schemas
  in `lib/transport/ipc-schemas.ts`. When adding a new `IpcCommands` entry, add
  a corresponding schema to the registry so responses are validated before
  reaching application code.
- Add or update transport adapter tests when changing invocation or
  subscription paths (for example, `test/unit/electron-ipc-transport.test.ts`).
  For component-level transport usage, mock
  `lib/transport/electron-ipc-transport` and verify `on`/`off`/`emit` calls to
  confirm correct wiring without coupling to internal component rendering
  behaviour.
- Track progress against `lib/TRANSPORT_MIGRATION_MAP.md` and keep all
  transport-facing command and bootstrap-path follow-ups visible before any PR.

Package-local build checks are available via:

- `bun run build:shared`
- `bun run build:frontend`
- `bun run build:backend`
- `bun run build:packages`

### Move a pane between tabs

The native **Send to** menu displays tab numbers but sends stable identifiers
in the `move pane` event. The renderer bootstrap routes the event to `movePane`
in `lib/actions/term-groups.ts`. The action calls `resolvePaneMove` against the
current group tree before dispatching `TERM_GROUP_MOVE_PANE`. A stale source or
missing destination leaves the layout and focus unchanged.

The reducer moves the existing leaf beside the destination's active pane and
collapses the vacated split. The action focuses the moved session. Starting a
shell or disposing of the original terminal here would lose running work. See
`test/unit/tab-reorder.test.ts` for stale menu choices and
`test/e2e-deep/send-pane.e2e.ts` for shell and terminal continuity. The same
test checks that a context-menu Copy action writes the selection captured from
an inactive split pane. `app/ui/selection-copy.ts` binds that selection to the
main-process clipboard callback; the native Copy role would copy the focused
web contents instead.

## Command registry practice

Roadmap item `1.2.1` introduces shared command contracts and deterministic
registry APIs. Follow these rules for command-system changes:

- Define command contracts in `shared/src/types/commands.ts` and import them via
  `@shared/types/commands` from runtime modules.
- Keep registry implementations deterministic by returning `list()` output in a
  stable order (`CommandId` lexical ordering).
- When a command includes `argsSchema`, validate arguments via registry helpers
  and return structured `CommandValidationError` objects with `code`,
  `commandId`, and schema `issues`.
- Preserve compatibility surfaces used by current runtime/plugin paths
  (`registerCommandHandlers`, `getCommandHandler`, and `getRegisteredKeys`).
  The dispatcher migration is complete: these remain the registry's storage and
  lookup surface, and `lib/command-dispatch/` reads them through its adapters,
  but every keybinding, UI control, and plugin invocation now runs through the
  dispatcher. Do not add a second execution path.
- Use `detectKeybindingConflicts(...)` in `app/runtime/plugin-runtime.ts` when
  testing exact shortcut collisions after precedence merges; the helper reports
  deterministic conflicts for remaining duplicate shortcuts.
- Add or update unit coverage in `test/unit/command-registry.test.ts` and
  `test/unit/command-registry-validation.test.ts` for create, read, update, and
  delete (CRUD) semantics, deterministic ordering, compatibility aliases,
  invalid-schema handling, validator-cache invalidation, and validation error
  behaviour.
- Add or update precedence/conflict coverage in
  `test/unit/runtime-plugin-settings.test.ts` when changing runtime keybinding
  merge or conflict-detection behaviour.

## Command dispatcher practice

Roadmap item `4.1.1` makes `lib/command-dispatch/` the renderer's only path
from an invocation to a command handler. Follow these rules when adding or
changing commands:

- Pass commands contributed by a composition root through
  `commandRegistrations`. The dispatcher registers them on the injected
  `registry` before building its catalogue. Supply an isolated registry in
  tests.
- Register the command through `register` in `lib/command-registry.ts`, or
  through a plugin's `registerCommands`, with a stable identifier,
  `metadata.title`, `kind`, and the argument and result schemas it needs. The
  dispatcher resolves it through the registry catalogue; do not add a parallel
  execution path for a new source.
- Write renderer handlers against `RendererCommandRequest` from
  `lib/command-registry-handlers.ts`. A handler receives the `invocation`, the
  normalized `args`, `signal`, `dispatch`, and `triggerEvent`, and returns
  `JsonValue | undefined` or a promise of one. Legacy `(event, dispatch)`
  handlers keep working through `toRendererCommandHandler`.
- Accept `request.signal` in any handler that can be cancelled, and stop
  cooperatively: check `signal.aborted` between steps, pass the signal to
  fetches, and return promptly. The dispatcher settles the invocation as soon
  as the signal aborts; it cannot stop the handler's work for it.
- Declare optional arguments as nullable. Absent arguments are normalized to
  `null` before validation, so a command that may run without arguments declares
  `type: ['object', 'null']`; `SEARCH_CLOSE_ARGS_SCHEMA` in
  `lib/commands/search-close.ts` is the worked example. A schema that admits
  only `object` rejects every keybinding that binds the command without
  arguments, which is why Escape needs the `null` arm.
- Invoke commands from UI code through `useCommandInvoker()` from
  `lib/command-dispatch/inbound/command-dispatcher-provider.tsx`. The hook fixes
  `source` to `ui`, so a component cannot claim another source, and it
  resolves a structured failure outside the provider rather than throwing.
- Test through the dispatcher's ports.
  `test/testUtils/command-dispatcher-fakes.ts` supplies in-memory fakes for the
  five ports and records the machine trace. Do not use `mock.module` for
  dispatcher suites: the ports exist so a test can inject a seam, and a
  process-wide module mock defeats that isolation.
- Property tests must set an explicit `numRuns` and a per-test timeout, and
  must not use timers. `cancellation.property.test.ts` uses `RUNS = 200` and a
  30-second timeout; ordering comes from `fc.scheduler()`, not from sleeping.
- Run the focused stress suite with
  `bun test --concurrent test/unit/command-dispatch/` before relying on the
  default `make test` result.
- Respect the settings surface through the dispatcher's own gate. A command
  that must run while settings is active needs an entry in
  `lib/settings/surface-command-gate.ts`; everything else is disabled at
  admission by `createSettingsSurfaceCatalogue` and refused at execution by
  `createSettingsSurfaceExecutor`
  (`lib/command-dispatch/adapters/settings-surface.ts`), wired through the
  `settingsSurface` option of `RendererDispatcherDependencies`
  (`lib/command-dispatch/compose.ts`). Do not add a second check in the handler.

See [Command dispatch architecture](command-dispatch-architecture.md) for the
component map. [ADR 009](adrs/adr-0009-frontend-command-dispatcher-contract.md)
records the contract's rationale.

## Configuration format practice

Roadmap item `1.3.1` moves repository config handling to JSON5-only semantics
for active configuration files:

- Parse and write `config.json5` as JSON5 (including comments and trailing
  commas).
- Do not rely on `.hyper.js` migration; legacy migration paths were removed.
- Persist user keybinding overrides in `keybindings.json5`, not inside
  `config.json5`.
- Persist runtime plugin settings under `config.plugins.<plugin-id>` in
  `config.json5`.
- Keep config-validation diagnostics structured with required fields:
  `path`, `message`, and `suggestedFix` (optional `docHint` and `defaultHint`
  may be included when available).
- Preserve user-authored comments and formatting when roundtripping
  `config.json5`; avoid full-file canonical rewrites for targeted runtime
  settings updates.

The config schema (`shared/schemas/schema.json`, copied to
`app/config/schema.json`) and the keybindings schema
(`shared/schemas/keybindings.schema.json`, copied to
`app/config/keybindings.schema.json`) are generated, but tracked. `bun install`
regenerates them from `postinstall`, and `bun run generate-schema` runs the
same chain by hand:

1. `typescript-json-schema` derives the config schema from the types in
   `typings/config.d.ts`;
2. `bin/generate-keybindings-schema.ts` derives the keybindings schema from
   `keybindingsJsonSchema()` in `app/config/keybindings-codec.ts`, so editors
   and the runtime cannot drift apart;
3. `bin/sync-shared-schema.mjs` copies both schemas into `app/config/`.

Keep the committed copies in step with their sources, because CI regenerates on
checkout: a stale file passes locally and then changes under the build.
`typescript-json-schema` names each definition after the TypeScript type it
came from, so renaming a type in `typings/` or `shared/src/types/` rewrites the
generated `$ref` keys. Read those names from the schema rather than hardcoding
them, and confirm `bun run generate-schema` leaves the working tree clean
before committing a type change.

## Configuration layering and reloadability practice

Roadmap item `3.1.2` defines configuration layering rules and hot-reload
semantics. Follow these rules when adding or changing configuration settings:

### Layering rules

Configuration merges in the following precedence order (highest to lowest):

1. **Runtime overrides** (ephemeral, in-memory only, not persisted)
2. **User config** (`config.json5`)
3. **Built-in defaults** (bundled with the app)

Workspace-level overrides are deferred to a future milestone.

Merge semantics:

- **Objects**: deep merge (nested properties recursively merged).
- **Arrays**: replace (user array completely replaces default array).

Keybindings follow a parallel layering model:

1. **Core defaults** (`app/keymaps/<platform>.json`)
2. **Plugin defaults** (runtime contributions, not persisted)
3. **User overrides** (`keybindings.json5`)

The current merge does not yet match that order.
`mergeRuntimePluginKeybindings()` in `app/runtime/plugin-runtime.ts` spreads
the runtime contributions first and the resolved keymaps second, so core
defaults override plugin defaults. Legacy `decorateKeymaps` hooks then run over
the merged map and can modify user bindings. `KEYMAP-001` in
[Tracking issues](tracking-issues.md) tracks aligning the merge with the order
above.

[Configuration architecture](configuration-architecture.md) describes the
modules that carry this out, the start-up and reload data flow, and the
verified policy boundary.

When touching keybinding storage:

- Treat `config.json5.keymaps` as a legacy bootstrap source only. At start-up,
  and only while `keybindings.json5` is missing, existing user keymaps may be
  copied there once; after that, `keybindings.json5` is the source of truth. A
  reload never copies, so a file deleted during a session stays deleted until
  the next start. The create is decided from an earlier observation and is not
  atomic against another process: a file created in between is replaced rather
  than kept, which [#270](https://github.com/leynos/velocetty/issues/270)
  tracks.
- Keep `keybindings.json5` JSON5-compatible, including comments and trailing
  commas.
- Preserve the last known good in-memory keybindings if `keybindings.json5`
  becomes invalid during hot reload, and surface structured diagnostics rather
  than clearing active shortcuts.
- Extend the tests named in `docs/configuration-architecture.md` when the file
  format or reload behaviour changes. The codec, service, store, watcher,
  layering, and tree-resolution claims each have a named test file there.
- Keep `app/config/keybindings-policy.ts` pure. It is verified by `make prove`.
  The guards in `bin/prove.sh` police the proof, not the TypeScript: they
  reject Dafny trust constructs other than the admitted `emptyUserKeymaps`
  axiom and require a positive verifier summary per listed source. They never
  inspect TypeScript function bodies, so a green proof does not establish that
  an `extern` body such as `emptyUserKeymaps` is pure. Keeping Electron,
  filesystem, and clock access out of the policy is still a review duty.

Use `resolveConfigLayers()` from `app/config/layering.ts` to resolve the
effective configuration:

```typescript
import {resolveConfigLayers} from './config/layering';
import type {configOptions} from '@shared/types/config';

const defaults = {} as configOptions;
const userConfig = {} as Partial<configOptions>;
const runtimeOverrides = {} as Partial<configOptions>;

const effectiveConfig = resolveConfigLayers(defaults, userConfig, runtimeOverrides);
```

### Keybindings storage internals

The storage path is split into a pure verified policy, an adapter store, a
service, an importer, and a watcher; the composition root in `app/config.ts`
wires them together.

- **`KeybindingsStore`** (`app/config/keybindings-ports.ts`): the driven port
  for the file, exposing a short `label`, `read()`, `peek()`, and `write(text)`.
  `read()` records a `keybindings-read` span and warns on failure, while
  `peek()` performs the same read with no span and no warning;
  `exportKeybindings` uses `peek()` because export is a query that must not add
  noise to the read telemetry. The port carries no filesystem path and no raw
  error, so a caller cannot persist through anything but the port.
  `createFileKeybindingsStore` in `app/config/keybindings-store.ts` supplies
  the filesystem implementation, which replaces the file through a temporary
  sibling and fails closed on an unresolvable symlink chain.
- **`createKeybindingsService`** (`app/config/keybindings.ts`): owns the
  last-known-good state and the reload, start, import, and export operations.
  It takes a `codec`, a `KeybindingsReporter`, and a `KeybindingsStore`, so
  parsing, reporting, and storage are all supplied by the caller.
- **`KeybindingsReporter`** (`app/config/keybindings-ports.ts`): the closure
  the service calls with one bounded notice per event.
  `createKeybindingsNotifier` in `app/config/keybindings-notifier.ts` is the
  edge implementation, and it composes the sentences a user reads.
- **`ConfigImportKeybindings`** (`app/config/import.ts`): the type of the
  `keybindings` option accepted by `createConfigImportModule`, that is, the
  `{reload, start}` pairing the importer calls.
- **`ConfigImportResult`** (`app/config/import.ts`): what `_import` returns —
  the parsed `config`, the coarse `ConfigImportReport`, and the unflattened
  `KeybindingsLoadOutcome`. The outcome keeps `origin`, `basis`, and `cause`
  available, so the composition root can report the migration without
  re-deriving it from the coarser report vocabulary.
- **`KeybindingsLoadOutcome`** (`app/config/keybindings-ports.ts`): the
  discriminated union of `applied` (with `origin`) and `kept` (with `basis`,
  `cause`, and `diagnostics`) results that `start` and `reload` return.
- **`ConfigImportPaths.keybindingsPath`** (`app/config/import-sources.ts`): the
  single resolved path of `keybindings.json5`. The sibling `keybindingsDir`,
  `keybindingsSchemaFile`, and `keybindingsSchemaPath` fields describe where
  the schema copy belongs.
- **`ConfigImportNotify`** (`app/config/import-report.ts`): the notification
  port `(title, body?, details?)`, so the loader and importer never import
  Electron's notifier directly.
- **`canBootstrapUserConfig`** (`app/config/import-sources.ts`): whether a
  start-up may create `config.json5`. An active Hyper tree, an unreadable
  active path, and a bundled default config that fell back to the safe defaults
  all suppress it. The fallback is applied for that run, but writing it would
  make a degraded template the user's permanent configuration, so a later
  start-up with a repaired installation still bootstraps the file.
- **`createConfigWatcher`** (`app/config/watcher.ts`): coalesces a burst of
  directory events into one complete reload. It takes an injected `handle`,
  `fileNames`, `debounceMs`, `schedule`, `cancel`, and `onReload`, plus optional
  `metrics`, `onReady`, `reconcileOnReady`, `spans`, and `warn`.
- **Composition root** (`app/config.ts`): creates the store, the codec, and the
  notifier, and calls `removeStaleTemporaryFiles()` itself at start-up. Stale
  temporary cleanup is therefore a start-up decision of the root, not part of
  the service's contract. It also exports `importKeybindings` and
  `exportKeybindings`, the two entry points a future IPC layer will call
  (roadmap items 4.2.2 and 5.1.2). No IPC caller exists yet: the exports are a
  main-process API only.
- **`fixConfigDefaults`** (`app/config/fix-config-defaults.ts`): completes the
  decorated configuration's colour map. `withDefaultColors` in
  `app/utils/colours.ts` layers the supplied palette underneath the colours it
  is completing, so a partial map keeps its own values and gains the rest. When
  the supplied palette is absent, the last-resort palette stands in and the
  map's own colours still win.
- **`decorateProfileConfig`** (`app/config.ts`): the composition root's
  decoration entry point, called by `getDecoratedConfig`. It reads the
  profile's merged configuration, copies `config.colors` before the plugin
  decoration runs, passes that copy to `fixConfigDefaults` as the fallback
  palette, and returns the completed configuration. The copy is the palette the
  import applied, which already reflects the user's configuration; a plugin
  that removes a colour therefore falls back to the imported value, then to the
  last-resort palette, rather than to a fresh read. Decoration never re-reads
  the bundled file, so a read fault after start-up cannot change the colours of
  an open window.
- **Import and export APIs** (`app/config/keybindings.ts`):
  `importKeybindings` validates the text and writes it through the store. It
  never changes the in-memory shortcuts; the next reload applies the file. A
  successful write clears the unsaved-seed flag. A failed write reports
  `failed` and keeps the flag, so a seed that never persisted is retried at the
  next start. Valid text is stored verbatim: import does not re-serialize it,
  and the active keymaps change on the next reload rather than at the moment of
  import. `exportKeybindings` is a query: it reads through `peek()`, adding no
  read span and no warning, and returns the stored text unchanged rather than
  re-serializing it.
- **`resolveConfigLocations`** (`app/config/config-tree.ts`): the pure selector
  behind `paths.ts`. It takes the platform, the environment paths, the
  development override, and the `probe` and `sameFile` predicates, and returns
  the active file, the creation path, the Velocetty directory, the
  `keybindingsPath`, and the shadowed candidates. The probe distinguishes
  presence, a broken link, absence, and `inaccessible`; an unreadable active
  path is reported with `inspection: 'inaccessible'`, which tells start-up to
  keep the defaults rather than bootstrap a file that may already exist.
  `shared/src/config/config-tree.ts` mirrors it for the CLI, and a parity test
  keeps the two copies in step.

Injecting these dependencies keeps the service, importer, and watcher testable
in `bun test` without Electron, a real clock, or a real filesystem. See
[Configuration architecture](configuration-architecture.md) for the data flow.

### Configuration health signals

Each import attempt emits one attempt line and exactly one bounded record on
`console.info`. An attempt that throws instead emits its bounded
`import failure` record on `console.warn`, so a reader filtering for
`console.info` must not assume every attempt produced a decision record. Each
completed operation emits one span line, and each refused atomic-write rename
or watcher failure emits one record on `console.warn`. All of them carry only
values from a closed vocabulary, so neither a path, a command identifier, nor a
shortcut can leak into a log.

```text
[config] import attempt phase=reload
[config] import decision phase=reload config=applied configSource=velocetty
  keybindings=applied origin=file announced=true
  attempts:1,applies:1,parseFailures:0,readFailures:0,fallbacks:0,
  importFailures:0,retries:0,writeFailures:0,watcherFailures:0,
  settingsApplies:0,settingsRejections:0,settingsFailures:0,
  settingsWriteRetries:0,settingsDurabilityUnconfirmed:0
[config] span operation=reload outcome=applied ms=2
[config] span operation=watcher-dispatch outcome=applied ms=2
[config] span operation=settings-write outcome=applied ms=1
[config] import failure phase=reload cause=thrown
  attempts:2,applies:1,parseFailures:0,readFailures:0,fallbacks:0,
  importFailures:1,retries:0,writeFailures:0,watcherFailures:0,
  settingsApplies:0,settingsRejections:0,settingsFailures:0,
  settingsWriteRetries:0,settingsDurabilityUnconfirmed:0
[config] keybindings rename attempt=1 category=busy exhausted=false
```

The attempt line is written before the import runs, so an import that throws
before it can report anything is still counted. A reload that throws before it
can report a per-file outcome emits the failure record instead of a decision
record: there is no outcome to describe, and claiming one would invent
evidence. The error itself is still reported by the watcher after the failure
record is written.

The decision record is one line, with the counter snapshot appended; long
records are shown wrapped here. Its fields mean:

- `phase` is `startup` for the first import and `reload` for a watched change.
- `config` is `applied`, or `fallback` when `config.json5` could not be read or
  parsed and the bundled defaults filled in. A fallback carries `cause=parse`
  when the file was read but rejected, and `cause=read` when it could not be
  read at all.
- `configSource` is `development`, `velocetty`, or `hyper`, naming the tree the
  active configuration file came from. A fallback adds `fallbackBasis=defaults`
  so a record never leaves the replacement source implicit.
- `keybindings` is `applied` with an `origin` (`file`, `missing`, `seeded`, or
  `seeded-unsaved`), or `kept` with the surviving `basis` (`last-known-good` or
  `empty`) and the `cause` (`invalid`, `unreadable`, or `deferred`). A parse
  failure, a read failure, and a deferred bootstrap are therefore three
  distinct records rather than one indistinguishable "kept".
- `announced` records whether "Configuration updated" was shown. A suppressed
  notice still leaves its decision in the record.
- `attempts` counts imports, `applies` counts keybindings files put into
  effect, `parseFailures` and `readFailures` separate invalid content from an
  unreadable file, `fallbacks` counts imports that used the bundled defaults,
  `importFailures` counts imports that threw, `retries` counts refused rename
  attempts, `writeFailures` counts every failed `keybindings.json5` write
  including a bootstrap seed and a refused replacement target, and
  `watcherFailures` counts a watcher handle error and a failing watcher close.
  The `settings*` counters describe settings-tab writes: `settingsApplies`
  counts edits the service applied, `settingsRejections` counts edits it
  refused because the field is not editable, `settingsFailures` counts a
  refused write or a protocol failure, `settingsWriteRetries` counts retried
  configuration-file writes, and `settingsDurabilityUnconfirmed` counts writes
  whose directory entry could not be flushed. All counters are cumulative for
  the process lifetime.
- `category` is `permission` for `EPERM` and `EACCES`, `busy` for `EBUSY`, and
  `other` for anything else. `exhausted` marks the attempt that ended the
  write, so a retry that later succeeds emits only `exhausted=false` events.
- A span's `operation` is `startup`, `reload`, `watcher-dispatch`,
  `keybindings-read`, `keybindings-write`, or `settings-write`; its `outcome` is
  `applied`, `fallback`, or `thrown` for the import operations, `present`,
  `missing`, `unreadable`, `written`, or `failed` for the storage operations,
  and `applied` or `failed` for a settings write. `ms` is the elapsed time
  rounded to a whole millisecond, so a span line is a completion record rather
  than an in-progress marker.

`createConfigMetrics`, `createImportRecorder`, and `createConfigSpanRecorder`
live in `app/config/config-metrics.ts`, `app/config/config-observability.ts`,
and `app/config/config-spans.ts`. The metrics factory is an in-memory counter
tally that takes no sink; the import and span recorders take their sink as a
parameter, and the span recorder also takes its clock, so a test can assert the
exact text, counters, and elapsed times without Electron. A seeded migration
that could not be written is recorded as `origin=seeded-unsaved`; it applies in
memory, but the counter line and the record do not claim a completed migration.

### Reloadability classification

Every configuration key must have a reloadability classification:

- **`live`**: Changes apply immediately without restart (theme, fonts,
  keybindings).
- **`restart`**: Changes require application restart (shell settings, update
  channel).

Classify new settings in `shared/src/constants/config-reloadability.ts`:

```typescript
// In profileConfigReloadability (or rootConfigReloadability for root keys)
newSetting: {
  classification: 'live', // or 'restart'
  rationale: 'Brief explanation of why this classification was chosen'
}
```

Classification guidelines:

| Live-reloadable                          | Restart-required                        |
| ---------------------------------------- | --------------------------------------- |
| Theme/UI appearance (colours, padding)   | Backend transport (shell, shellArgs)    |
| Font settings (family, size, weight)     | Update channel / auto-update settings   |
| Cursor appearance (shape, blink, colour) | Environment variables (env)             |
| Keybindings                              | WebGL renderer (deferred to CONFIG-001) |
| Custom CSS (css, termCSS)                | Process-level configuration             |

### Detecting and handling config changes

Use `createReloadHandler()` from `app/config/reload-handler.ts` to process
config reloads with automatic classification:

```typescript
import {createReloadHandler} from './config/reload-handler';
import type {configOptions} from '@shared/types/config';

const currentConfig = {} as configOptions;
const newConfig = {} as configOptions;

const handler = createReloadHandler({
  getCurrentConfig: () => currentConfig,
  applyLiveConfig: (config) => { /* apply live changes */ },
  emitRestartWarning: (diagnostics) => { /* notify user */ }
});

const result = handler.processReload(newConfig);
// result.appliedLive: keys applied immediately
// result.restartRequired: diagnostics for keys requiring restart
```

### Settings UI integration

When building settings UI components:

1. Use `useConfigReloadability({configKey})` to obtain `requiresRestart` and
   `classification` for a setting.
2. Display restart-required indicators using `RestartRequiredIndicator`
   component, passing `requiresRestart` from the hook.
3. Show inline warnings when users modify non-reloadable settings using
   `InlineRestartWarning` component, passing `classification` from the hook.
4. Use `keyRequiresRestart(key)` for imperative checks outside React render.

Example:

```tsx
import {RestartRequiredIndicator, InlineRestartWarning} from
  '../components/restart-required-indicator';
import {useConfigReloadability} from '../hooks/use-config-reloadability';

function ShellSetting() {
  const hasChanged = true; // example: derived from form state
  const {requiresRestart, classification} = useConfigReloadability({configKey: 'shell'});

  return (
    <div>
      <label>
        Shell Path
        <RestartRequiredIndicator
          requiresRestart={requiresRestart}
          tooltip="Changing the shell requires a restart to take effect."
          ariaLabel="Requires restart"
        />
      </label>
      <input type="text" />
      <InlineRestartWarning
        classification={classification}
        show={hasChanged}
        message="This change will take effect after restarting the application."
      />
    </div>
  );
}
```

### Testing requirements

Add unit tests when adding new configuration settings:

- Verify reloadability classification via
  `test/unit/config-reloadability.test.ts`.
- Validate merge semantics in `test/unit/config-layering.test.ts`.
- Test hot-reload detection in `test/unit/config-hot-reload.test.ts`.

### Deferred features

The following features are explicitly deferred:

- **WebGL renderer hot-reload**: Tracked under CONFIG-001 in
  `docs/tracking-issues.md`.
- **Workspace-level overrides**: Will be implemented in a future milestone.

## Terminal link activation

`createWebLinkHandler` in `lib/utils/web-link.ts` checks the live modifier for
both plain URLs and OSC 8 links. A non-empty modifier must be held. The cached
terminal receives a fresh handler on remount.

In `app/ui/window.ts`, `terminalLinks` from `app/utils/terminal-links.ts` binds
the `open external` listener. It calls `webUrl` in `app/utils/web-url.ts` to
allow only absolute HTTP and HTTPS destinations without control characters,
preserving the original spelling for the browser handoff. The window denies
every renderer popup. `registerWindowDrops` from `app/ui/window-drops.ts` owns
`will-navigate` file and web URL forwarding to session input. Keeping the
navigation path separate prevents the browser handoff and popup policy from
acquiring the unrelated file-drop dependency. Diagnostics use fixed categories
and omit destinations and error text.

The renderer sends `open context menu` to the main window listener with
`{selection, link?}` from `MainEvents`. For a link action the main process emits
`invoke link command` with a `LinkMenuCommand` from `RendererEvents`. The
renderer forwards the command to its dispatcher. `lib/index.tsx` supplies the
registry and link command registrations to `composeRendererDispatcher`; the
composition uses that injected registry for registration, lookup, validation
and execution.

The renderer captures a `LinkTarget` from `shared/src/types/links.ts`. The
`anchorLinkTarget` adapter in `lib/utils/dom-link.ts` reads rendered text. The
main process checks the payload with `externalLinkTarget` in
`app/ui/external-link-target.ts`, which uses the generated runtime projection of
`shared/src/types/links.ts`. URL validation preserves the captured destination
through the browser handoff. The function `linkMenuItems` in
`app/ui/link-context-menu.ts` binds actions to that captured target.
`createLinkCommandHandlers` in `lib/commands/links.ts` accepts `{url: string}`
for `link.open` and `link.copyUrl`, and `{text: string}` for `link.copyText`.
Notifications retain these actions while Settings is active.

Run the focused link unit tests and the packaged `bun run test:e2e:fast` suite.
The browser is replaced by a recorder in the Electron test.

```sh
bun test --isolate test/unit/web-link*.test.ts test/unit/terminal-links.test.ts test/unit/window-drops.test.ts
```

### Renderer anchor binding

In `lib/index.tsx`, call `bindAnchorLinks` from
`lib/utils/anchor-link-activation.ts` once per renderer root. Call the returned
disposer before unmounting so the next root receives each action only once. Its
`Ports` contract takes `document` and `isMac` for event handling, `invoke` for
commands, `menu` and `subscribe` for menu requests and responses, and `notify`
for failures. Primary clicks dispatch `link.open` with source `ui`. Context
menus capture the target with `anchorLinkTarget` and pass it to `menu`.
Commands received through the subscription use source `menu`. `Terms` passes
its existing `isMac` value through `TermGroup` to each `Term`, so terminal link
activation and macOS Control-click do not read process state directly.

## Internal module seams

These modules are the seams a test drives directly rather than through the
whole application. Their collaborators — module resolution, filesystem
inspection, sinks, and applied state — differ, but each seam is small enough to
exercise without Electron or a real clock.

### Plugin loading

`createPluginLoader` in `app/plugins-load.ts` builds the loader for one
configured list of plugin directories. Its dependencies are
`availableExtensions` (the extension names any one of which makes a module a
usable plugin), `requireModule` (module resolution rooted at the plugin
directory), and the `log`, `warn`, and `notify` sinks. A module that exposes no
extension API, or that throws while being required, is reported and left out
rather than aborting the rest: one broken third-party plugin must not stop the
window from opening.

The loader writes to a console sink only through its numbered-position rule. A
plugin is identified by its 1-based position in the configured list, never by
its directory name or manifest version, because both are user text that would
otherwise be copied into a log. The list is the installed plugins followed by
the local plugins, so the second entry is still "plugin 2" when the first
failed to load. A notification is the deliberate exception: it names the plugin
by its basename, because the user has to find that entry in their configuration
to fix it.

`test/unit/plugin-loader.test.ts` drives the loader without module mocking. It
passes a scripted `requireModule` backed by a `Map` from specifier to exports
(an `Error` value is thrown to stand for a load failure) and captures `log`,
`warn`, and `notify` in arrays. Each assertion is therefore a value the loader
produced, not a process-global it mutated.

### Readiness reconciliation

`app/config/watched-file-stamp.ts` owns the comparison that catches a save
landing during the watcher's initial scan, when chokidar suppresses events for
files it finds. `readWatchedFileStamp` reads one file's identity as a tri-state
stamp: `present` with its size and modification time, `absent` when the only
failure is `ENOENT`, or `unreadable` for any other inspection failure.
`captureWatchedFileStamps` reads every watched file, `stampsMatch` compares a
baseline against a fresh reading, `createWatchedFileReconciler` turns the
baseline into the predicate the watcher asks on readiness, and
`settleWatchedFileStamps` reconciles the baseline itself.

An unknown identity never compares equal, including to another unknown one. Two
failed inspections that were both read as "absent" used to match, which let a
save that landed while inspection was failing go unreconciled; the third state
is what prevents that. The cost is one redundant reload when a file is
genuinely unreadable, which is the safe direction.

The baseline is captured *before* the start-up import reads the files, not
after it. Capturing afterwards could describe a file's new identity while the
application still holds the old text, so the scan would see no difference and
the change would never be reconciled. Capturing first can only cost a reload.

A file that start-up itself wrote — a bootstrapped `config.json5` or a seeded
`keybindings.json5` — is settled to its new identity only while it still holds
the exact text the import applied. An edit that landed in between keeps the
earlier identity, so readiness still sees the difference. A start-up-written
file that has since been deleted settles to an unknown identity: its pre-import
identity is also `absent`, and keeping it would let the deletion match and
never reconcile. Readiness reloads when at least one watched file moved or
could not be inspected.
[Configuration architecture](configuration-architecture.md) describes where the
stamps sit between the importer and the watcher.

### Bounded logging

`boundedErrorCode` and `describeError` in `app/utils/error-code.ts`, and
`logNotificationShown` in `app/utils/notification-log.ts`, are the shared route
from a failure to a log line. Their rule is that a log carries a bounded
failure category or errno code, and never a filesystem path or a raw error
message.

`boundedErrorCode` keeps an error's `code` only when it names a known Node
errno, so a crafted or path-bearing string is dropped. `describeError` adds the
constructor name, again only from the standard built-in names, and reports
`UnknownError` for a non-`Error` value. `logNotificationShown` writes a fixed
marker plus, when the caller supplied them, the operation, the category, and
that bounded description; it never prints the notification's title or body.

Two reasons drive the rule. A closed vocabulary keeps records countable for
aggregation, and user-facing text can repeat a path, quote the user's file, or
name a command they wrote. The full text stays in the notification, where the
person who must act on it can read it.

### Schema copy

`ensureSchemaFiles` in `app/config/schema-copy.ts` copies the bundled JSON
schemas beside the configuration files that use them. Its one policy rule is
about the legacy tree: new copies always go to the Velocetty tree, and the
legacy Hyper tree is refreshed only when a copy of that name is already there.
Upgrading a Hyper install therefore never creates a new file in it. The
destination directory is created first, and a failed copy is returned rather
than thrown, so a stale schema degrades editor validation without stopping
start-up.

### Configuration composition

The configuration root is now composition rather than storage. The read-only
queries — `getConfig`, `getProfiles`, `getKeymaps`, `getPlugins`, and the
decoration helpers — live in `app/config/config-queries.ts`, while
`app/config/current-config.ts` is the single owner of the applied
configuration: the start-up command and the reload path each store the config
their import produced, and `getCurrentConfig` throws when queried before
start-up has stored one. `app/config.ts` keeps the wiring: it builds the
adapters, runs the start-up command, and re-exports the query surface, so
neither the queries nor the watcher has to be wired back to the module that
constructed them. `app/config/startup-import.ts` owns the order that command
runs in — capture the watched files' stamps, prepare the tree, import, then
settle the files the import wrote — so the composition root cannot reorder it
by accident and the sequence is tested directly.

Six further modules sit behind that root, each with one responsibility:

- `app/config/startup-session.ts` records one start-up import: the span it ran
  in and the bounded record it emitted.
- `app/config/import-bootstrap.ts` performs the start-up writes — plugin
  directories, schema copies, and the `config.json5` bootstrap — that a reload
  must never repeat.
- `app/config/import-defaults.ts` reads the bundled defaults and the shipped
  platform keymap without creating, copying, or announcing anything.
- `app/config/import-faults.ts` announces a bundled-file fault to the user at
  most once per process.
- `app/config/keybindings-store-reporting.ts` turns the keybindings store's
  bounded results into spans, warnings, and the write-failure counter.
- `app/config/keybindings-rename-retry.ts` holds the retry policy for renaming
  a temporary keybindings file into place, for the platforms that briefly
  refuse the rename.

[Configuration architecture](configuration-architecture.md) places each of them
between the importer, the store, and the observability sinks.

### Command dispatch

`app/commands.ts` builds the application's command table rather than exporting
one. `createCommandTable(dependencies)` takes a single `CommandDependencies`
object and returns a `CommandTable`, an index signature that yields a
`CommandHandler` or `undefined` for a command identifier the application does
not answer. `createCommandDispatcher(table)` wraps that table in the
`CommandDispatcher` the rest of the main process calls: it looks a command up
and ignores an identifier the table does not define.
`createReloadableDispatcher(initialTable)` does the same, and also returns a
`refresh` function that replaces the table without changing the dispatcher's
identity. `app/start.ts` rebuilds the table whenever it rebuilds the
application menu, because the menu is built from the current profiles: a
profile the user adds during a session then reaches both the menu entry and the
handler behind it, while a window opened earlier still reaches the rebuilt
table through the dispatcher it already holds.

`CommandDependencies` is the complete list of what a handler may reach outside
itself: `openWindow` (optionally for a profile), `openSettingsWindow`,
`markerSink`, `openConfig`, `updatePlugins`, `installCLI`,
`addSystemContextMenu`, `removeSystemContextMenu`, `popupApplicationMenu`,
`getGoldenPathMessage`, `profileNames`, and `isHamburgerMenuEnabled`. A handler
imports no Electron module, no configuration query, and no plugin runtime; the
composition root, `app/start.ts`, supplies the real adapters instead. That is
why the dispatcher is injected rather than module-level: a table built over
doubles can be asserted in a test process with no application around it, and a
command that reaches around its dependencies fails there rather than in a
packaged build. `test/unit/command-table.test.ts` builds the table this way and
checks each command's effect, including the ordered effects of a command that
performs more than one.

The desktop adapter reports cold queue counts when adding and draining
requests. Invalid SSH links are rejected before queueing. The queue does not
discard accepted cold requests. Before the window factory is ready, the explicit
`not-ready` result keeps activations in the startup queue. Once the factory is
ready, an unavailable factory or a thrown creation error is reported as a route
failure; it is not turned into another cold queue entry.

`app/launch-failure.ts` separates the live-session query, notification command
and local recovery policy. Each failed launch notifies immediately. A single
microtask checks the live session registry after the synchronous queue drains.
Only an empty window starts a local session, so a later successful launch
suppresses recovery and multiple failures share one terminal. If that terminal
also fails to start, a second notification reports the failure without exposing
process details. Recovery can run again on a later request. Desktop diagnostics
record a bounded link rejection reason, the start and outcome of local
recovery, and an allowlisted error kind on failure. The recovery logger is
injected from the startup composition root. Diagnostics omit link contents and
exception messages. The desktop adapter emits individual events for
troubleshooting. It does not aggregate connection rates.

The main-process `notificationLink` schema in `app/utils/notification-link.ts`
accepts only HTTP and HTTPS links. A rejected link leaves the notification text
visible. In `lib/components/notification-link.tsx`, `NotificationLink` uses
`activateWebLink` to check the destination again on click. The fetch adapter
uses `receiveNotification(input, show)` in `app/notifications.ts` to validate
the payload before passing the accepted message to its renderer delivery
callback.

[ADR 017](adrs/adr-0017-ssh-desktop-activation.md) records the choice of system
client and notification link policy. The SSH activation path starts with
`registerDesktopOpens` in `app/desktop-opens.ts` before asynchronous
configuration. Windows and Linux start separate processes. Each checks its own
final launch argument for an `ssh://` prefix with `sshArgument` in
`app/utils/ssh-arguments.ts`. The URL parser rejects more than 2048 characters.
There is no single-instance lock. macOS delivers `open-url`. In
`app/openssh-adapter.ts`, `sshExecutable` selects the system client from the
platform and system root, and `buildLaunch` converts a validated destination to
the executable and separate arguments. `inspectSshAddress` in
`app/utils/ssh-address.ts` returns a destination containing only host, login
and port. The queue holds that destination. `createDesktopSshLaunchPortFactory`
in `app/desktop-ssh-launch.ts` adapts it through the injected launch builder
and window session factory. A refusal leaves the default session available.

`createDesktopActivationRoutes` in `app/desktop-activation.ts` separates file
and SSH events. It queues file paths through its injected
`deliverFile(window, path)` callback and passes only validated destinations to
the SSH queue. For example, a rejected URL increments the rejection count
without launching a session or logging the URL. `createDesktopQueueDiagnostics`
connects queue depth, delivery counts and launch timings to the injected
diagnostics and logger.

`createLiveSessionQuery` in `app/launch-failure.ts` turns the session count
into a boolean query. `createLocalRecoveryPolicy` coalesces failure recovery
until the synchronous queue drains and starts a local session only when no
session is live. `createLaunchFailureNotificationCommand` maps a fixed failure
kind to a fixed message. `createLaunchFailureReporter` receives a
`notify(kind)` callback and combines these ports; `app/ui/window-activation.ts`
builds the `add notification` RPC payload at the Electron boundary. In
`app/utils/launch-diagnostics.ts`, `failureKind` classifies errors and
`createRecoveryLogCommand` sends bounded recovery outcomes through an injected
log sink. Read process totals with `diagnostics.readLaunchCounts()`. The
startup adapter owns the diagnostics instance. It supplies a monotonic clock
and logs the duration of each launch, recovery attempt and early exit with a
snapshot of counters. The fixed keys distinguish accepted and rejected
destinations, launch failures, early exits and local recovery starts, successes
and failures. No destination or user data enters the counters.

`createOpenQueue` in `app/window-opens.ts` owns the process queue. Its required
window-creation and diagnostics ports make creation state and observability
explicit. Its `bind` method associates a window with the main-process session
factory. Window creation, full navigation and RPC initialization delimit the
queue lifetime. The generic queue exposes `awaitDocument(window)` to hold
deliveries while a document is being replaced. The Electron adapter in
`app/desktop-opens.ts` calls it only for a full main-frame navigation. In-page
navigation keeps the receiver. If a window closes before initialization, its
replacement receives cold requests before the activation that created the
replacement. The default session runs only when neither is present.

Each SSH request reaches the bound factory directly, with its executable and
arguments applied after decoration. A synchronous failure reports
`ssh-launch-failed` with an allowlisted error `kind` and continues to the next
activation. An empty window requests a default session. An existing SSH process
that exits quickly never triggers a shell retry. `bindWindowActivation` in
`app/ui/window-activation.ts` composes the per-window launch port,
process-queue binding and ordered RPC-init delivery; `newWindow` supplies the
window-specific session and UI callbacks. Startup passes debug flags and the
identifier generator through named window options. The registry uses
`trackBrowserWindow` in `app/window-tracking.ts` to clean up closed windows.

In `app/desktop-opens.ts`, `registerOsEvents` routes the launch argument and
subsequent OS events through the same queue. The window gate distinguishes
startup from a ready process without a window factory. Only startup defers
delivery. Launch counters are private to each diagnostics instance. Timings
publish a snapshot so later events cannot change a previously reported count.

`parseSessionExtraOptions` in `app/ui/session-options.ts` validates session
options before window creation. An AppImage discovers the environment using the
default shell, and the session exit policy reports a quick SSH failure without
retrying it as a shell. `createWindowOptions` in `app/ui/window-options.ts`
combines the platform, debug flags, configuration and requested window values
before plug-in decoration. Its companion `app/ui/window-setup.ts` supplies
Electron and filesystem access for working-directory selection.

In `app/start.ts`, the startup adapter reads `UPGRADE_EXTENSIONS` and supplies
the downloader, session registry and warning sink to `installDevExtensions` in
`app/dev-extensions.ts`. Production startup skips both the download and
registry access.

The output wiring shares the application's existing start-up and window entry
points. Two helpers keep host policy separate from the restore path.
`configureSshProtocolClient` in `app/utils/ssh-protocol-client.ts` handles
production SSH registration and CLI setup. The adapters in
`app/ui/window-setup.ts` delegate to the policy functions in
`app/utils/session-working-directory.ts`.

- `launchWorkingDirectory(configuredDirectory, argv, platform)` calls
  `selectLaunchDirectory` to prefer an absolute launch argument, then the
  configured absolute directory, then the home directory.
- `preservedWorkingDirectory(cfg, active, profile)` calls
  `selectPreservedDirectory` to check the active session's profile and
  directory before reusing it.

The dispatcher reaches every surface that runs a command:

- `newWindow` in `app/ui/window.ts` wires the window's `command` RPC listener
  and its context menu to the dispatcher. The required `outputDependencies`
  option supplies the diagnostics port described in
  [the terminal output section](#terminal-output-during-hide-and-restore). The
  window factory accepts one options object.

  ```text
  newWindow({windowOptions, cfg, execCommand, markerSink, outputDependencies, activation, runtime, onCreated, profileName})
  ```

  The `activation` option supplies the process queue and launch factories.
  `newWindow` passes them into `app/ui/window-activation.ts`, which binds
  queued desktop activations to the window before the renderer initializes.
  `app/ui/window-events.ts` registers geometry and local-session handlers. Its
  lifecycle shows the window and refreshes its background before delivery, then
  fetches notifications; development builds skip the updater.
- `registerWindowSessions` in `app/ui/window-sessions.ts` receives its ports
  from `newWindow`. It owns the per-window `new`, `exit`, `resize`, `data` and
  `info renderer` events.
- `createMenu(getLoadedPluginVersions, execCommand)` in `app/menus/menu.ts`
  passes it to the menu builders under `app/menus/menus/`.
- `contextMenuTemplate(selection, execCommand, writeText)` in
  `app/ui/contextmenu.ts` builds the shell and edit submenus and binds Copy to
  the clicked pane's captured selection.

`app/config/config-watch.ts` reports the keymaps marker through
`emitKeymapsMarker(report, keymaps, marker)`. The applied keymaps arrive as a
parameter, so the line names the configuration the import that just finished
produced rather than whatever state happens to be stored.

### Settings editing and persistence

The full design is in
[settings-tab-architecture.md](settings-tab-architecture.md); these are the
seams a test drives directly rather than through the whole application.

`app/config/json5/` is the shared comment-preserving edit boundary. Its
`index.ts` exports `json5Document`, `propertyKey`, `Json5Parser`,
`setPropertyAtPath`, and `removePropertyAtPath`, and both the config writer
(`app/config/config-file-writer.ts`) and the plugin runtime
(`app/runtime/plugin-runtime-json5-roundtrip.ts`) edit through that surface
instead of re-serializing the file. `test/unit/json5-document-edit.test.ts` and
its property suite drive the edits with real documents; the property suite also
walks the fixtures in `test/fixtures/json5-config/`.

`writeConfigEdit` and `writeConfigEditSync` in
`app/config/config-file-writer.ts` are the only functions that write the user's
config file. Both take a `ConfigWriterDependencies` grouped into `ports` (the
file port, clock, platform, process ID, and write token), `reporting` (the log
sink and optional counters), and `revision` (the shared revision record).
`createConfigWriterDependencies` in `app/config/config-writer-composition.ts`
is the one place that assembles those groups: it takes every process-supplied
value as a parameter, and `app/start.ts` is the only production caller that
supplies them. Neither the settings service nor the plugin runtime imports the
revision module or a process global.

`createNodeConfigFileSystem` supplies the production file port, and
`createMemoryConfigFileSystem` in `test/testUtils/config-file-port.ts` supplies
a `MemoryConfigFileSystem` that records every write, so a test can assert that
a refused edit never reached disk. `writeConfigEdit` retries the whole critical
section; the policy, its counter, and its bounded lines live in
`app/config/config-write-retry.ts` (`classifyWriteFailure`, `recordRetry`,
`recordFailure`). The plugin runtime uses `writeConfigEditSync`, one pass,
because it persists during module evaluation; it is the writer's second adapter
path, and its only policy exemption is the plugin namespace.

`createWriteQueue` in `app/settings/write-queue.ts` serializes settings writes.
Every write submitted to the queue starts after the one before it settles, a
refused write still releases the queue for the next one, and each caller
receives its own outcome. A new settings write path must go through this queue
rather than calling the writer directly.

`createPluginSettingsPersistence`
(`app/runtime/plugin-settings-persistence.ts`) is the write-once step behind
the plugin runtime: `app/start.ts` configures it with the shared port and calls
`plugins.ensureRuntimeDefaultsPersisted()` at start-up, and the
decorated-config getters never write. A call before configuration, or a thrown
attempt, logs a bounded line and leaves the step un-run so a later call retries.

`app/runtime/plugin-settings-merge.ts` holds the two rules the runtime applies
before it writes plugin settings.
`mergePluginSettingsDefaults(namespace, manifests)` returns a new namespace,
built with object spread, in which each manifest's settings defaults sit under
the values already stored, together with a patch for every plugin whose
resolved settings changed; it reads its argument but never assigns into it.
`mergePluginEnabledSettings(manifestDefaults, existing, enabled)` returns one
plugin's stored settings with `enabled` applied over them and mutates neither
input. The only caller of the first is `ensureRuntimePluginSettingsPersisted` in
`app/runtime/plugin-runtime.ts`, which persists each patch and returns the
returned namespace.

`createConfiguredSettingsService` in `app/settings/settings-composition.ts` is
the settings service's composition root. It receives the resolved path, the
file port, the defaults query, the default profile name, the metrics and spans,
the bounded log sink, and the `ConfigWriterRuntime`; `app/start.ts` is its only
production caller. The file-system port is created once in `app/startup.mts`
and passed with the marker sink to both `config.setup` and `startMainProcess`.
The main-process call also receives `opens`, `createSshLaunchPort`,
`createLaunchFailureReporter` and `sessionRuntime` through
`StartMainProcessOptions`, so the watcher, the sweep, the settings service and
the plugin runtime share one file-system adapter. It builds the service's
reader with `createConfigDocumentReader`
(`app/settings/config-document-reader.ts`), which owns the file reads, the
JSON5 parse, the parse-failure diagnostic, and the file-kind classification.
The service receives only `FileRead` values, so it never parses text; its
snapshot read is `readSnapshot()`, named for the disk work it does, and the
renderer's gateway exposes the same name.

`concernsKeyPath` in `app/config/key-concerns.ts` is the one rule for whether a
diagnostic concerns a key or one of its descendants. The settings precheck and
the writer's per-edit diagnostics both use it, and a new key-scoped check must
use it too rather than testing a path prefix itself.

`defaultsConfigOf` in `app/config/config-defaults.ts` projects the import
module's defaults query onto the `config` object the snapshot reports, and
`getConfigDefaults` in `app/config.ts` is the config root's query that supplies
it. A non-object default becomes `{}`, so the settings tab never reports a
default it cannot edit.

`stringifyJson5` and `sortKeys` live in `app/config/json5/stringify.ts`, beside
the edit core rather than in `app/config/json5-config.ts`.
`validateConfigOptions` in `app/config/json5-config.ts` remains the schema
validation entry point the service's pure validation module calls.

The scanner and key parser have their own direct suite.
`app/config/json5/lexer.ts` owns comment skipping, quoted-string ends,
identifier characters, Unicode escapes, and line positions, and
`app/config/json5/keys.ts` parses quoted, unquoted, and escaped object keys.
`test/unit/json5-lexer.test.ts` exercises those primitives directly; the
document-edit and property suites exercise the operations built on them.

`app/settings/settings-file-kind.ts` decides whether the resolved config path is
`json5` or `legacy-json`. The settings service takes that `SettingsFileKind`
as a dependency and never inspects a path itself; `app/start.ts`, the test
harness, and the convergence model each classify their own path with
`fileKindFor`.

`app/config/chokidar-handle.ts` is the only module that touches chokidar, and
`app/config/config-watch.ts` drives it. It exports
`createChokidarHandle(directories)`, which returns the `WatcherHandle` from
`app/config/watcher.ts`: a non-recursive watch (`depth: 0`,
`ignoreInitial: true`) with `on` for `add`/`change`/`unlink`, `onError`,
`onReady`, and an async `close`. A test drives the real adapter over a
temporary directory without constructing the import, notification, and metric
collaborators a reload needs.

`app/config/config-file-write-io.ts` owns the atomic replacement and the
start-up sweep: `writeFileAtomically` writes a sibling temporary file with the
target's exact mode, fsyncs it, renames it over the target, and fsyncs the
directory on POSIX, returning `confirmed` or `unconfirmed` durability. Its path
and text arguments are the branded `ConfigFilePath` and `ConfigFileText`, built
with `asConfigFilePath`/`asConfigFileText`, and the only caller is the writer.
`sweepTemporaryFiles` removes a crashed write's sibling at start-up and reports
a real failure as one bounded line.

`app/config/config-document-edit.ts` holds the writer's pure decision:
`editConfigDocument(text, edit, guard)` returns the edited `Json5Document` or a
`ConfigWriteFailureReason` with diagnostics, and `parseDocument` answers the
parsed JSON5 value or null. No file system is involved, so the edit, policy,
and schema rules are tested directly in
`test/unit/config-document-edit.test.ts`. `app/config/config-write-types.ts`
owns the `ConfigEditRequest`, `ConfigWriteGuard`, and
`ConfigWriteFailureReason` vocabulary shared by those modules.

`app/config/config-write-state.ts` owns the one process-wide write state: the
monotonic config revision and the hash of the text the writer last recorded.
The module exports the `configWriteState` port (`ConfigWriteState`), and
nothing below the entry point imports its functions directly: `app/startup.mts`
hands the port to `config.setup`, and `app/start.ts` builds the writer runtime
from it. The writer allocates a revision and records the hash; the watcher's
self-write comparison reads them, so both sides agree on one record per
process. The module is deliberately a singleton, with direct tests in
`test/unit/config-write-state.test.ts` and
`test/unit/config-watch-selfwrite.test.ts`.

`selfWriteVerdict` in `app/config/self-write-verdict.ts` takes the watched
path, a read port, the recorded hash, and the hash function explicitly, and
returns `'self-write'`, `'external'`, or `'unreadable'`. `app/config.ts` only
wires the port and the recorded hash. The watcher announces anything that is
not a self-write, logs `[config] self-write check failed reason=unreadable` for
the unreadable case, and treats an absent file as external without a line.

`settingsRejectionLine` in `lib/settings/rejection-line.ts` builds the one
bounded line for a transport rejection: the category always, and a name only
from the built-in error names, so caller-supplied text cannot forge a line or
leak a path. It is the only approved logging path for a transport rejection.

Three hooks in `lib/containers/` own the window container's effects.
`useDispatcherKeybindings(bundle, lastConfigUpdate)` reloads the dispatcher's
keymap whenever the bundle arrives or the configuration revision changes, and
its cleanup resets the keymap when the bundle is replaced or the window
unmounts. Unlike the other two it is not gated while settings is active,
because the settings surface still resolves commands through the same keymap
and the dispatcher's own gate decides which ones run.
`useSettingsReturnFocus( isSettingsSurfaceActive, activeSession, focusActive)`
focuses the active terminal session whenever settings becomes inactive, so
returning from the tab puts focus back on the terminal the browser does not
focus for us; it has nothing to clean up.
`useTermSelectAll(isSettingsSurfaceActive, onSelectAll)` subscribes the
terminal to the transport's `term selectAll` request only while settings is
inactive, and its cleanup unsubscribes the same listener, so Edit → Select All
cannot change the hidden terminal's selection while the settings tab owns input.
`lib/settings/file-state-messages.ts` derives the banner and the per-row
disabled reason from the file status, including the distinct `unreadable`
state, so the container only wires them to the view.

`ConfigWriteOutcome` uses the writer's own `ConfigWriteFailureReason`
(`app/config/config-file-writer.ts`). `app/settings/settings-projection.ts`
projects it onto the renderer's `SettingsWriteFailure` with one total table
behind `settingsFailureOf`, so a reason added on one side without the other is
a compile error. The same module owns the snapshot projection; the service
stays an orchestrator of reads, prechecks, policy, and writes, and its pure
validation lives in `app/settings/settings-validation.ts`.

The settings seams and the double each test uses:

- `createSettingsService` (`app/settings/settings-service.ts`) — the
  behavioural suite runs it over `createMemoryConfigFileSystem` and a quiet
  `ConfigWriterDependencies`; the convergence property uses the same port
  through `test/testUtils/settings-convergence-model.ts`.
  `test/unit/settings-service-reader-seam.test.ts` drives the service with a
  supplied `FileRead` and no file text. Its composition suite
  (`test/unit/settings-composition.test.ts`) asserts the writer uses the
  supplied token, process ID, and revision port, and that a read leaves the
  file unchanged.
- `registerSettingsIpcHandlers` (`app/settings/settings-ipc.ts`) — its suite
  registers the handlers against a `serviceDouble()` and a stubbed
  `ipcMain.handle` from `test/testUtils/electron-path.ts`.
- `createTransportSettingsGateway`
  (`lib/settings/adapters/transport-settings-gateway.ts`) — its suite passes a
  `transportOf` fake whose `invoke` answers each channel directly.
- `createFieldStore` (`lib/settings/field-store.ts`) — its suite drives it
  with `createFakeGateway()`, whose deferred writes resolve or reject one
  outcome at a time.
- `checkWritePolicy` (`app/settings/settings-write-policy.ts`) — a pure
  predicate over a key and a JSON value, so it needs no double; the parity
  suite checks it as a table.
- `stepField` (`shared/src/settings/field-state.ts`) and
  `searchFieldIndices` (`shared/src/settings/search.ts`) — the verified domain
  functions behind the field machine and the search box. Their proofs live in
  the same directory as `field-state.dfy` and `search.dfy` with generated
  `.dfy.gen` artefacts; the proofs cover the stated transitions and selection
  relative to `fieldMatchesQuery`, while normalization and the IPC boundary
  stay outside them and are covered by the property suites.
- `observeSettingsWrite` (`app/config/config-spans.ts`) — the one wrapper that
  records a settings write's span, counter, and bounded refusal line; a test
  passes a write that resolves, refuses, or throws.
- `transportSafeValues` (`app/settings/transport-values.ts`) — the pure
  projection of parsed values onto the renderer's JSON-safe payload.
- `createTranslator` (`lib/i18n/create-translator.ts`) — the dictionary-backed
  translator the settings hook (`useSettingsTranslation`) is built on; the hook
  is what the container and panel model read their strings through.

`createConfigWatchRuntime` (`app/config/config-watch.ts`) wires the watcher to
the importer, and `shouldNotifyReload` (`app/config/import-report.ts`) decides
whether a reload announces itself. `test/testUtils/config-watch-harness.ts`
imports the composition root over a mocked chokidar, Electron, and config
adapters, and `shouldNotifyReload` is tested as a table in
`test/unit/config-watch-integration.test.ts`.

## Visible-only WebGL rendering practice

Plug-ins that read renderer diagnostics should handle `WebGL` and `DOM`. The
former `Canvas` fallback now reports `DOM`. A pane can switch backends during
its lifetime. Avoid binding plug-ins to the presence of a canvas element. Use
the terminal API to read the buffer.

Roadmap item `2.1.1` introduces visible-only WebGL allocation. Follow these
rules when changing terminal rendering behaviour:

- Use the pane visibility model in `lib/utils/pane-visibility.ts`, which treats
  a pane as visible only when it is on the active tab, has non-zero bounds, and
  is not occluded.
- Use `lib/utils/webgl-context-pool.ts` for WebGL capacity and LRU bookkeeping.
  `lib/utils/webgl-renderer-pool.ts` owns the shared pool singleton, capacity
  wait queue, and cross-pane slot transfers for `Term` instances.
- `getWebGLContextPool()` reads the shared pool without changing it.
  `reconfigureWebGLContextPool(maxContexts)` explicitly changes capacity and
  wakes waiting panes. `WebGLRendererPoolCoordinator` owns the queue and
  accepts an injected logger in tests. `acquireWebGLSlot(pool, uid, onEvicted)`
  transfers the LRU slot for an explicit request. `releaseWebGLSlot(uid)` frees
  an owned slot and cancels that pane's pending wait when it hides or closes.
- Keep renderer switching in `lib/components/term.tsx` and continue reporting
  renderer changes through `Term.reportRenderer(...)` so diagnostics and About
  dialog reporting stay consistent.
- Respect the `webGLRendererMaxContexts` config value (default `16`, positive
  integer). A runtime change replaces the shared pool and resynchronizes active
  terminals.

## WebGL context-loss recovery practice

Roadmap item `2.1.2` introduces context-loss fallback and retry behaviour.
Roadmap item `2.2.1` adds WebGL allocation and fallback metrics. Follow these
rules when changing context-loss handling and renderer instrumentation:

- Keep context-loss handling in `lib/components/term.tsx` wired through
  `onWebGLContextLoss`.
- On context-loss or pool-eviction events, immediately detach the WebGL addon
  and let xterm restore its built-in DOM renderer.
- Keep retry behaviour bounded via existing failure controls:
  `webglFailureCount`, `webglLastFailureAt`, `webglCooldownMs`,
  `webglFailureThreshold`, and `webglFailureDecayMs`.
- Keep deterministic retry scheduling in
  `scheduleDeterministicRendererRetry()` and preserve timer cleanup in
  `componentWillUnmount()` to avoid leaked retries.
- Keep retry entry through visibility/pool coordination
  (`syncRendererForVisibility` and explicit pool reconfiguration) so retries
  occur only when pane visibility and pool capacity allow a safe WebGL reattach.
- An explicit request can evict the least recently used pane. A timed retry
  waits for a free slot and checks capacity again before attaching. Hiding or
  closing a pane cancels its wait. The state-machine test in
  `test/unit/term-webgl-retry.property.test.ts` covers early reveals, competing
  requests and teardown with a controlled clock.
- `waitForWebGLSlot({pool, uid, schedule})` in `webgl-renderer-pool.ts`
  registers one callback per waiting pane. A real slot release wakes the
  waiters, which recheck capacity on their next animation frame. An LRU
  eviction transfers ownership directly and does not wake them. Pool
  replacement wakes waiters after clearing the old allocations.
- `decideWebGLRetry` and `WebGLRetryState` in `lib/utils/webgl-retry-state.ts`
  retain recovery intent after the failure counter decays. `Term` owns the
  cooldown clock and applies the decision to the browser renderer.
- A new wait logs `webgl-retry-deferred` with the pane identifier and pool
  occupancy. A release wake logs `webgl-retry-woken` with its reason. The About
  dialog reports the cumulative deferred WebGL retry count for active panes.
- Keep fallback instrumentation observable through:
  `console.warn('WebGL context lost. Falling back to DOM-based rendering.')`
  and renderer mode events from `Term.reportRenderer(...)` (`info renderer`,
  with optional `reason` values such as `context-loss`, `pool-evicted`, and
  `webgl-init-failed`), which feed renderer summaries in the About dialog.
- Keep allocation metrics aligned with renderer telemetry from
  `Term.reportRenderer(...)` and main-process aggregation in
  `app/utils/renderer-utils.ts`:
  - Current WebGL context count (`current`) tracks active WebGL renderer
    assignments.
  - Peak WebGL context count (`peak`) tracks the highest observed `current`
    value during the process lifetime.
- Keep diagnostics visibility in the About dialog detail output by including:
  - `WebGL contexts: current <n>, peak <n>`
  - `Renderer fallbacks: total <n>; reasons: ...`
- When tuning context-loss retry thresholds or fallback behaviour, update
  `docs/roadmap.md`, this guide, and the related renderer/pool unit tests in
  the same change to avoid docs/runtime drift.
- When adding or renaming fallback reasons or allocation metric fields, update
  this guide, `docs/roadmap.md`, and diagnostics tests in the same change.

## Dropped paths and session input

In `app/ui/window.ts`, `newWindow` calls `registerWindowSessions` from
`app/ui/window-sessions.ts`. This registers `createSessionInputHandler` from
`app/ui/session-input.ts` for the renderer's `data` event and supplies the
platform, Linux foreground reader, clock, latency recorder and refusal
reporter. Ordinary input passes through unchanged. For `escaped: true`,
`insertDroppedPath` calls `lookupForeground` in
`app/utils/foreground-shell.ts`. It returns a shell target or an explicit
failure reason. `literalResult` in `app/utils/shell-quoting.ts` returns either
literal text or a refusal with a bounded reason and shell name.
`insertDroppedPath` reports a refusal or writes the literal once.

`app/ui/window-session-ports.ts` supplies the PTY factory, plug-in decorators,
host directory readers, clock and diagnostics. `app/ui/session-options.ts`
validates the renderer request before decoration. The window registers only the
decorated session ID and uses it for output, renderer events and exit cleanup.
A duplicate ID triggers a notification before PTY creation, leaving the live
session intact. Run `bun test test/unit/window-sessions.test.ts` to exercise
the registry through an in-memory RPC adapter.

On Linux, `app/utils/linux-foreground.ts` reads the PTY leader's foreground
group from field eight of its procfs stat record. A missing group or unreadable
executable prevents insertion. All platforms require a live PTY.

On macOS, `pty.process` reports the foreground group leader. An unknown leader
or failed lookup prevents insertion. Even a recognized leader can have a child
reading input in the same group. The adapter therefore selects
`unverifiedForeground`, the same restricted target used on Windows because
ConPTY cannot identify the reader. Both platforms accept ordinary paths in
double quotes. Expansion syntax, double quotes and trailing or consecutive
backslashes prevent insertion, including UNC paths. Broader support is tracked
in [issue #511](https://github.com/leynos/velocetty/issues/511).

Other Unix hosts use `pty.process` directly. When a specific shell is selected,
`literalResult` applies these rules.

- sh, bash, zsh, dash, ksh and ash receive `O'Brien` as `'O'\''Brien'`.
- powershell and pwsh receive `O'Brien` as `'O''Brien'`. U+2018 through
  U+201B also double inside the literal.
- cmd.exe receives `two words` as `"two words"`. Double quotes, exclamation
  marks and percent signs are refused to avoid ambiguous expansion.

All shells refuse Unicode control characters. Missing PTYs, failed process
lookups and unknown shells also prevent a write. The main process logs a fixed
reason and an allowlisted shell name or `unknown`. A refusal contributes no
input-to-write latency sample. Never include path or process details.

With Linux, Bash, pwsh and the Electron ABI build of node-pty installed, run
`bun run build` to emit the session adapter. Then run
`RUN_E2E=1 bun test test/e2e/dropped-path.e2e.test.ts`. The fast lane discovers
the test automatically. It runs the renderer action with a transport double and
sends its messages through the window data handler to real PowerShell nested in
a Bash PTY. This checks the session boundary without requiring a desktop drag
gesture.

### Dropped web and file URLs

`newWindow` in `app/ui/window.ts` registers both URL handlers through
`registerWindowDrops` in `app/ui/window-drops.ts`. The `will-navigate` handler
always prevents navigation so the terminal keeps its session, even for an
unsupported target such as `about:blank`. Renderer popups are denied without
sending their URLs to the shell.

The navigation handler uses `droppedInput` in `app/utils/dropped-url.ts`. It
returns validated text or a fixed refusal reason. Check for controls before
parsing, since the URL parser can discard tabs and line breaks. For HTTP(S),
forward `parsed.href`. For a file URL, validate percent escapes and UTF-8
strictly with `decodeURIComponent`, checking for controls in the decoded path.
Pass the original parsed URL to `fileURLToPath` with the selected platform and
check the converted path again.

On refusal, the window reports one warning through its injected sink. The
operation is `dropped-link`, the handler is `will-navigate`, and the category is
`control-character`, `invalid-encoding`, `malformed-url` or
`unsupported-scheme`. Never log a URL, path, decoded text or parser error. The
exact field checks in `test/unit/window-drops.test.ts` cover both handlers.

On success, the window emits `session data send` once with `uid: null`, the
validated `data` and `escaped: true`. The renderer selects the session. Its
input handler applies the shell rules above, including the cmd.exe expansion
restrictions and the stricter Windows ConPTY character set.

The Linux PTY fixture also sends a web link through the window handler,
renderer action and nested PowerShell. Both POSIX and PowerShell checks assume
a fresh, unquoted argument position. They cannot establish the editing context
of a live prompt. The Windows conversion test uses an injected converter.
Native Windows shell execution remains unverified.

## Terminal output during hide and restore

[ADR 011](adrs/adr-0011-pty-output-restore.md) explains the recovery policy.

### Session and renderer modules

In the main process, `SessionKind = 'shell' | 'ssh'` in
`app/session-environment.ts` distinguishes normal shell sessions from SSH
sessions. `createSessionEnvironment(profile, shell, ports, kind = 'shell')`
builds the profile-aware PTY environment through `SessionEnvironmentPorts`; for
an SSH session, AppImage environment discovery uses the configured default
shell. `SessionRuntimePorts` in `app/session.ts` passes `kind` to its
`environment(profile, shell, kind)` port. `Session` options accept an optional
`kind`, and the constructor's optional second argument overrides
`SessionRuntimePorts` for PTY creation, time, environment, warnings and shell
defaults. An environment read failure propagates before the PTY starts. A
fallback shell uses the same adapters. `resolveSessionExit` in
`app/session-exit.ts` classifies PTY exits. `formatSessionExitMessage` in
`app/session-exit-message.ts` formats the startup fallback diagnostic.

`DataBatcher` in `app/session-data-batcher.ts` decodes and batches PTY output.
A flush preserves incomplete UTF-8 characters in the decoder. Count their bytes
in the batch where they become complete. The 200 KiB threshold includes the UID
prefix. A single oversized decoded chunk can exceed it. `SessionOutputFlow` in
`app/session-output-flow.ts` tracks progress against `OUTPUT_HIGH_WATER_BYTES`
and `OUTPUT_LOW_WATER_BYTES`. `SessionOutputRouter` in
`app/session-output-router.ts` delegates inter-process communication (IPC)
validation and frame sizing to `app/session-output-protocol.ts`. There,
`parseOutputAcknowledgement` and `parseOutputRestoreRequest` return either
validated data or a rejection for the router to report.
`sessionOutputByteLength` excludes the UID prefix from the count. The router
sends valid messages by UID to `SessionOutputChannel` in
`app/session-output-channel.ts`. Each channel connects one PTY to its flow and
flushes the batcher before emitting a restore barrier. The main process
supplies the diagnostics port to every window through the required
`outputDependencies` option of `newWindow`.

The renderer creates one `OutputRegistry` (`lib/utils/output-registry.ts`) in
`lib/index.tsx` and shares it with bootstrap and middleware.
`OutputRegistryContext` in `lib/components/output-registry-context.ts` supplies
the same registry to terminal panes. In `lib/store/plugin-output-metadata.ts`,
`trackPluginOutputGroups(plugins.middleware, wiring)` receives the same
registry as the writer. It calls `TerminalOutput.beginSourceOutput(bytes)`
before invoking plugins. In `lib/utils/output-source-group.ts`,
`OutputSourceGroup` tracks one invocation and `OutputSourceQueue` releases only
the longest contiguous prefix of settled invocations with every submitted
fragment parsed. A successful invocation must forward at least one write. Each
drain acknowledges only the last offset of that prefix. Repeated offsets cannot
advance progress. Closing the session invalidates outstanding callbacks.

Both the development and production variants of `configureStore(wiring)` in
`lib/store/configure-store.ts` require an `OutputWiring` object containing the
registry, an acknowledgement callback and an `OutputWriteDiagnosticsPort`. Pass
the same object to `createWriteMiddleware(wiring)` in
`lib/store/write-middleware.ts`. This factory replaces the former singleton as
the default export. The renderer uses `utf8ByteLength` and `isOutputByteOffset`
in `lib/utils/output-byte-offset.ts` to count source bytes and validate offsets.

Each session's `TerminalOutput` in `lib/utils/terminal-output.ts` queues writes
until mount using `PreAttachOutputQueue` in
`lib/utils/preattach-output-queue.ts`. After plugins run, the forwarding
callback sends the action and its source group together in a
`PluginOutputEnvelope` from `lib/store/plugin-output-envelope.ts`.
`pluginOutputEnvelope(action, source)` creates this private hand-off.
`readPluginOutputEnvelope` checks the module's unique symbol on the envelope.
The writer unwraps it before forwarding the plain action to reducers. A
deferred callback carries its original group even if other sessions dispatch in
between. The `write(request)` method accepts a `TerminalWriteRequest` with
`data`, `acknowledge` and `source`. Use `{kind: 'group', group}` for plugin
output or `{kind: 'offset', bytes}` for direct writes. Synthetic output uses a
null byte offset. Check `TerminalWriteResult.kind` for `accepted`, `closed` or
`stale-group`. The last two outcomes prevent late output from reaching a
replacement session.

Three units coordinate the return to a visible pane.

- `OutputParserProgress` in `lib/utils/output-parser-progress.ts` tracks
  completion and coalesces acknowledgements. The default `queueMicrotask`
  scheduler combines callbacks from one parser slice without waiting for
  another timer. Tests can pass `TerminalOutputOptions.scheduleAcknowledgement`
  to control that boundary.
- `OutputRestoreBarrier` in `lib/utils/output-restore-barrier.ts` checks the
  restore token and offset. It owns the `RESTORE_TIMEOUT_MS` policy and decides
  whether a timeout still applies to the current restore.
- `OutputPresentation` in `lib/utils/output-presentation.ts` coordinates
  the restore timer, render subscription and reporting for one generation. On
  each mount, `createOutputSurface` in `lib/utils/output-surface.ts` binds
  xterm refresh, render events and pane opacity to that view.

The presentation coordinator keeps the timer and render subscription together
because they race to finish the same generation. Whichever finishes first must
cancel both resources and report the decision once. The injected scheduler
controls timing and the reporter owns logging policy. Keeping parser progress in
`TerminalOutput` lets the cached xterm instance complete writes during a view
remount. A detached view cannot reveal a stale frame.

### Delivery and recovery

Bootstrap calls `ensureSession(uid)` on session creation. Use `lookup(uid)` for
late callbacks so they cannot recreate a closed session. Session exit calls
`close(uid)` and renderer teardown calls `closeAll()`. A pane remount only
detaches the view, preserving parser progress for the cached terminal.

The renderer entry point in `lib/index.tsx` supplies the acknowledgement sender
to the store and the restore request sender to the terminal components. The
contract in `shared/src/types/common.ts` uses three output control messages per
session.

- The renderer sends `session output ack` with `{uid, bytes}` after parsing.
- The renderer sends `session output restore` with `{uid, token}` on return.
- The main process replies with `session output barrier` carrying
  `{uid, token, bytes}`. Ignore replies for superseded restores.

Each session tracks the cumulative UTF-8 bytes sent to the renderer, excluding
the UID prefix. Call `OutputRegistry.reserveSourceBytes(uid, data)` once before
plugins decorate a write. Pass its `outputBytes` field into the plugin chain.
Synthetic writes omit this field. Send the latest parser acknowledgement once
per synchronous slice with a microtask. Keep that acknowledgement separate from
rendering. A hidden terminal can parse without producing frames. Keep keyboard
input and terminal replies independent of the output backlog.

Plugin middleware must forward source actions in order. Use `store.dispatch`
for thunks. Only plain actions reach the writer through `next`. A source action
can produce a prefix or several fragments through `next`. The source group owns
the cumulative offset. Its individual writes carry no offset. The group
completes once the plugin finishes forwarding and the final write has parsed.
Only then can the offset advance the restore barrier or resume the producer.
For example, if a plugin forwards a prefix followed by two fragments, parsing
the prefix and first fragment leaves the entire source batch pending.

Return a promise for asynchronous forwarding and settle it only after the last
call to `next`. Hold later source writes for the same session until then.
Dispatch unrelated synthetic output separately without a source offset. A
fallback shell inherits the session's pause until parsing catches up.

A throw or rejection ends forwarding. The terminal rejects retained `next`
calls after failure or credit release. The queue releases that group's credit
in order once all previously forwarded fragments have parsed. If the plugin
forwarded nothing, there is no parser callback to wait for. Never replay the
original data on failure. Doing so could duplicate a partial write or expose
content the plugin filtered. The caller still receives the exception or
rejected promise. A plugin that silently swallows a source action or never
settles its promise can still leave the producer paused.

`createDocumentVisibilitySource` in `lib/utils/output-visibility.ts` supplies
the document state and visibility subscription to the controller created by
`createOutputVisibilityController` in
`lib/utils/output-visibility-controller.ts`. Terminal panes forward their props
to the controller, which requests a restore on a transition to visible. A pane
can show output when the document is visible, the pane belongs to the active
root group and the terminal surface is active. Opening Settings moves the
terminal surface off-screen while leaving the active root mounted. Returning
from Settings therefore needs the same protection as a tab switch. Updates that
leave visibility unchanged do not start a new restore.

When a pane becomes active in a visible document, the main process flushes the
batcher and replies with a fixed byte offset. The renderer waits for that
offset, requests a full refresh, and shows the pane on render. Later writes
cannot extend the wait. The two-second timeout restores visibility even if a
callback never arrives. In that case the displayed buffer can still be stale.
Changing tabs or closing a session cancels the wait.

WebGL allocation follows the separate pane visibility policy. Opening Settings
releases each covered pane's WebGL context. Returning to the terminal triggers
a fresh eligibility check. Existing pool limits and failure cooldowns apply.

Pause the session's PTY at 512 KiB outstanding and resume at or below 128 KiB.
A batch that crosses the threshold and data already in flight can raise the
peak above 512 KiB. A blocked child may stop writing or reading input. Include
child timestamps and a second active pane when testing changes to these
thresholds.

### Output diagnostics

Only configuration types cross the process boundary through
`shared/src/types/output-diagnostics.ts`. Each process keeps fixed-size local
metrics without session labels. Launch with `VELOCETTY_OUTPUT_DEBUG=1` and
inspect `[terminal-output]` records with `kind` set to `summary` in the main
process and renderer consoles. Both processes sample the aggregates and
suppressed log counts at transitions, at most once per second.
`OutputLogWindow` in `lib/utils/output-log-window.ts` gives each renderer
warning and summary category a separate interval using the injected clock.

- In `app/runtime/output-diagnostics.ts`, `BackpressureDiagnostics` pairs
  `BackpressureMetrics` with `BackpressureLogger`. It counts pauses, resumes
  and pause reapplications. It records the last and peak pending byte counts
  sampled at transitions. `traceSessionOutputBarrier` wraps synchronous
  dispatch and records whether the channel emitted a barrier, closed or failed.
- In `lib/utils/restore-diagnostics.ts`, `RestoreDiagnostics` pairs
  `RestoreMetrics` in `lib/utils/restore-metrics.ts` with `RestoreLogger` in
  `lib/utils/restore-logger.ts`. It counts restore outcomes and records the
  count, total and maximum of latency samples.
- In `lib/utils/output-write-diagnostics.ts`, `OutputWriteDiagnostics`
  warns about an invalid `outputBytes` value at most once per second. The
  renderer writes the data in order but never acknowledges the invalid offset.
  This warning contains only the category `invalid-output-offset`. A separate
  one-second limit applies to `plugin-output-failed` warnings. These omit the
  exception, plugin name and terminal data.

By default, the main process logs PTY pauses and resumes at info level. It also
warns on invalid control messages and out-of-range acknowledgements. The
renderer warns when a restore times out. Info records share a rate limit of one
per second. Warnings have separate limits by category. No terminal content or
keyboard input enters the logs. Match events by session UID and compare the
completed offset with the target to diagnose a slow redraw.

Debug output also records restore requests, targets, reveals, closure and pause
reapplication. Enable `VELOCETTY_OUTPUT_DEBUG=1` to see
`session-output-barrier` timings for the synchronous flush and reply in the
main process. A `closed` outcome means the session ended or the pane became
hidden again during recovery. Match renderer span records by session UID and
restore token. The `barrier-round-trip` interval measures the wait for the main
process to flush and reply. The `restore` interval also includes parsing and
rendering. Compare their elapsed milliseconds to distinguish a slow reply from
a slow refresh.

`createTerminalOutputReporter` in `lib/utils/output-reporter.ts` counts restore
events per terminal. The [probe procedure](hidden-terminal-probes.md) covers
correlated measurements in an isolated test session.

### Link hit resolution

The terminal link handler checks live mouse reporting and selection before
opening either kind of URL. xterm can deliver an activation on mouse release
even after a drag. The Electron probe in `test/e2e/terminal-link-probe.ts`
checks drag selection and both SGR mouse reports without opening a browser.

`shared/src/types/web-link-candidates.ts` finds URLs and their UTF-16 offsets.
The xterm adapter maps those offsets to the cells of each logical row.

`TerminalWebLinks` in `lib/utils/terminal-web-links.ts` registers a provider
that preserves balanced parentheses, percent escapes and literal trailing
punctuation. Only a matching opener immediately before the URL identifies a
surrounding delimiter. In `(https://example.org/path;).`, the semicolon stays
in the destination. In `https://example.org/?q=hello)`, the closing parenthesis
stays too. Use OSC 8 for unambiguous explicit destinations. It masks OSC 8
labels before looking for plain URLs, even when the labelled destination is
unsupported. `lib/utils/terminal-link-cells.ts` reads OSC identities and
distinguishes wide-cell wrap padding from a space in the label.

`lib/utils/xterm-link-hit.ts` is the only reader of xterm 6.0.0's private
`_core._linkProviderService.linkProviders` and `_mouseService` fields. The
earlier xterm 5.3.0 checkpoint used `linkifier2`; the current adapter does not
read that field. It checks the pinned version and private shape before
resolving a terminal pointer hit, prefers OSC 8 over detected web links, and
fails closed when the shape changes. The captured target flows through the
renderer dispatcher to the main process, which validates HTTP(S) again before
calling the external opener. Clipboard commands keep the original URL string
and visible anchor label separate.

Issues #319 and #321 must recheck provider ordering, mouse coordinates and OSC
8 ranges when upgrading xterm. Port this adapter or replace it with a supported
hit-test API before changing the pinned version. Unit tests in
`test/unit/link-hit.test.ts` cover priority, scrollback and the failure path.

## Pseudo-terminal (PTY) batching and frame-timing benchmark practice

See the [hidden terminal replay investigation](hidden-terminal-replay.md) for
packaged PTY, parsing, and rendering measurements across visibility changes.

Roadmap item `2.2.2` adds a synthetic-load benchmark command for validation and
evidence capture.

- Run `bun run benchmark:pty-frame-timing` to generate deterministic benchmark
  evidence.
- The default evidence path is in the system temporary directory
  (`os.tmpdir()`):
  `<tmpdir>/benchmark-<project>-<branch>-pty-frame-timing-synthetic-load.json`.
- Override the output location with
  `bun run benchmark:pty-frame-timing -- --evidence-path /tmp/<name>.json`.
- The benchmark verifies the current runtime batching contract from
  `shared/src/constants/runtime-telemetry.ts` mirrored in
  `app/constants/runtime-telemetry.ts` (`PTY_BATCH_DURATION_MS = 16` and
  `PTY_BATCH_MAX_BYTES = 200 * 1024`) as used by `app/session-data-batcher.ts`.
- Treat benchmark output as valid only when all checks are `true` and `passed`
  is `true`.
- Runtime telemetry for this milestone is emitted through
  `Term.reportRenderer(...)` (`info renderer.runtimeMetrics`) and consumed in
  `app/utils/renderer-utils.ts`; keep renderer-side and main-process contracts
  in sync when adding or renaming metric fields.
- Verify diagnostics after instrumentation changes via the About dialog output:
  keydown-to-send latency, send-to-write latency, frame timing, long-frame
  counts, and PTY batching-parity status.

## Tab decoration provider practice

Roadmap item `1.3.1` introduces the golden-path tab-decoration provider seam.
When adding or changing provider behaviour:

- Register providers through renderer plugin hooks
  (`getTabDecorationProviders`) rather than ad hoc tab polling logic.
- Keep provider ordering deterministic by sorting with this precedence:
  `priority` descending, then provider `id` lexicographically, then stable
  registration index.
- Keep list-slot output bounded and deterministic:
  `badges` max 3 entries and `widgets` max 2 entries after deduplication.
- Trigger tab-decoration refreshes from explicit events (`subscribe` callbacks
  or provider registration lifecycle), never from `setInterval` polling loops.
- Add or update focused coverage in
  `test/unit/tab-decoration-providers.test.ts` and
  `test/unit/tabs-decoration-updates.test.ts` whenever merge or update logic
  changes.

## Context key and `when` practice

Roadmap item `1.2.2` introduces shared context-key contracts and deterministic
`when` expression evaluation. Follow these rules when changing context-aware
command or keybinding behaviour:

- Define context-key and `when` AST contracts in
  `shared/src/types/context-keys.ts` and import those contracts through
  `@shared/types/context-keys`.
- Keep parser grammar constrained to the documented operators in
  `docs/velocetty-design.md` (`&&`, `||`, `!`, `==`, `!=`, `<`, `<=`, `>`,
  `>=`, and parentheses).
- Use `lib/context-key-service.ts` for runtime context-key management and
  expression evaluation, and reuse compiled expressions (`compile(...)`) when
  evaluating the same expression repeatedly.
- Treat context values as explicit primitives (`boolean`, `string`, `number`,
  or `null`) and avoid ad-hoc component booleans outside the context-key
  service.
- Add or update unit coverage in `test/unit/context-key-service.test.ts` for
  all operators, precedence/grouping, parse failure indices, deterministic
  repeated evaluation, and parser edge cases such as empty expressions, stray
  operators, identifier variants, and string-escape handling.

## Linux display selection

The development runner and the packaged Linux launcher share
`build/linux/hyper-ozone.mjs`. They append `--ozone-platform=wayland` before
Electron starts only when all of the following hold.

- The environment contains `WSL_DISTRO_NAME` and `WAYLAND_DISPLAY`. The X11
  display is absent or local (`:0` or `:0.0`).
- The Wayland socket path is absolute or relative to an absolute
  `XDG_RUNTIME_DIR`. Each candidate must accept a connection within 500 ms.
- If the default relative socket, `wayland-0`, is not reachable there, WSLg's
  `/mnt/wslg/runtime-dir/wayland-0` is tried. After a successful connection,
  the launcher sets `WAYLAND_DISPLAY` to the absolute socket path and leaves
  `XDG_RUNTIME_DIR` intact. An inherited `WAYLAND_SOCKET` takes precedence over
  paths, so the launcher skips both probes in that case.
- This fallback does not apply to custom or absolute socket names, explicit
  Ozone or headless switches, remote X displays, or invocations after `--`.
- The invocation has no explicit Ozone backend, headless switch or literal
  argument separator. Node-mode commands bypass the launcher.

Appended switches preserve the leading directory or informational argument. The
Linux packaging hook keeps the desktop entry at `/opt/Hyper/hyper` and moves
the Electron binary beside it as `hyper-electron`. Package architecture checks
should inspect that binary and verify that `hyper` is executable. The CLI in
`resources/bin/hyper` still runs in Node mode and starts windows through the
public entry point. The wrapper replaces itself with Electron, retaining its
process ID and the existing sandbox options.

The development runner passes arguments and a separate environment to
electronmon. Both launchers emit the final failed socket probe as a bounded
reason such as `ENOENT` or `timeout`. Paths and raw errors stay private. If the
fallback connects, the initial failure is silent.

Run `bun test test/unit/linux-launch.test.ts` for the socket, staging and
argument contracts. For a packaged smoke test, use the
[display diagnostics](users-guide.md#sharper-linux-text-on-windows-subsystem-for-linux)
with the default, explicit X11 and headless launches. Compare the default with
explicit Wayland on WSLg. Check that the terminal accepts keyboard input and
clipboard paste, and verify the physical raster independently at native scale.
A virtual X display alone cannot qualify WSLg.

### Check the window chrome

Run the [window chrome probe](hidpi-chrome.md) for the window controls
mentioned above. Use a Linux package with the CSS build from #449 and the
launcher from #461. Install DejaVu Sans, DejaVu Serif, DejaVu Sans Mono and
`xvfb-run`. Point `HIDPI_EXECUTABLE` at the packaged entry point and run
`test/replay/hidpi/chrome.ts` with Bun. Set `HIDPI_FORCE_SCALE` for synthetic
trials. At 2×, set `HIDPI_REFERENCE_1X` to the corresponding 1× report
directory. Use `HIDPI_CHROME_SETUP=rpc` only for layout checks. It bypasses
keyboard shortcuts and cannot establish that they work.

The packaged profile menu test in `test/e2e-deep/profile-menu.e2e.ts` opens a
second tab and checks that the long title clips while the first menu item
remains clickable below the strip. Run it with the deep suite.

The [display decision](velocetty-design.md#linux-display-selection-on-wslg)
applies to `build/linux/hyper-launch`, which starts the packaged executable, and
`bin/run-app.mjs`, which starts the development runner.
`build/linux/hyper-start.mjs` applies the shared socket policy before replacing
the launcher with Electron. On Linux, `VELOCETTY_DISPLAY_DIAGNOSTICS=1` enables
`app/utils/display-diagnostics.ts` for the first window only.

### Packaged WSLg result on 28 December 2026

The [default launch report](evidence/hidpi-5.3/default-wayland/report.json)
records the earlier 02:00 UTC software Canvas trial on Ibara with Electron
45.2.1 and xterm.js 5.3.0. Before this change, the
[baseline](hidpi-baseline.md) selected XWayland by default. With the launcher
and no explicit backend, the 800 × 400 window selected Wayland at scale 2, zoom
1.2 and DPR 2.4. All three application frames were 1600 × 800. Their digests,
the terminal cells and the Windows host capture matched the
[explicit Wayland trial](evidence/hidpi-5.3/wayland/report.json). The 1472 ×
600 terminal crop matched native pixels exactly. The doubled 1× control
differed by 72,368 pixels. This comparison covers the terminal crop only.
Window chrome and accelerated rendering require separate checks.

The later packaged rerun at `2e38dafa` compared application frames only.
Default and explicit Wayland matched the earlier application image. The host
capture and doubled control in the linked report belong to the earlier trial.
The launcher log records the selected switch. Use the bounded Wayland protocol
and X11 window checks in the baseline procedure to verify the connection
independently. Leave ambiguous results unqualified.

In separate Xvfb trials, the packaged default and explicit X11 launches
reported scale 1, zoom 1.2 and DPR 1.2 with the same terminal bounds. Both and
the headless launch accepted keyboard input and a Ctrl+Shift+V paste into the
disposable shell. These trials used a private clipboard.

## esbuild build pipeline and safeguards

The repository now bundles with esbuild by default:

- `bun run dev`: esbuild watch mode plus `tsgo --build --watch`
- `bun run build`: production esbuild bundles plus `tsgo --build`
- `bun run build:hyper-app`: copy-only app artefact pipeline via esbuild
  support scripts

The 6.0 renderer bundles the scoped terminal family together. The 5.5
checkpoint mapped those packages through `rendererExternalRequireMap` and
included them in the snapshot lists. Keep both mechanisms free of terminal
packages on 6.0. The snapshot generator cannot parse the new distribution. Run
`bun test test/unit/xterm-package-family.test.ts` to check this boundary. See
the [6.0 checkpoint](xterm-runtime-smoke.md#scoped-60-application-checkpoint)
for scrollbar colours, keyboard routing and cursor callbacks.

Plug-ins must import terminal types from `@xterm/xterm` and add-on types from
the matching `@xterm/addon-*` packages. See the
[4.0.0 migration note](migration-xterm-5.5.md) and
[ADR 018](adrs/adr-0018-scoped-xterm-55.md).

### Experimental xterm.js 6 selection and cursor helpers

These contracts describe the experimental xterm.js 6 checkpoint tracked by
issue #321. [ADR 018](adrs/adr-0018-scoped-xterm-55.md) remains the proposed
record for the earlier scoped 5.5 checkpoint.

`lib/utils/resize-selection-record.ts` captures and compares a normal-buffer
selection against its surrounding text and wrap context. It does not change the
selection. `lib/utils/resize-selection.ts` provides
`resizeWithSelection(term, resize)`, which owns marker creation and disposal
and any selection changes. Pass a synchronous resize callback so the helper can
capture before resizing and restore immediately afterwards. It restores only a
range it can verify. It does not reconstruct an ambiguous selection.

`lib/components/cursor-frame.ts` provides `cursorFrame` using the terminal's
public `cols`, `rows`, `element` and `buffer.active` values. It converts the
visible cursor position into CSS-pixel geometry from the rendered
`.xterm-screen` rectangle. A pending-wrap column is clamped to `cols - 1`. It
returns no frame for a cursor outside the visible rows, a detached grid or a
grid with zero width or height. `lib/components/term.tsx` skips `onCursorMove`
in those cases and no longer reads cell dimensions from the private
`_core._renderService`.

ADR 002 still requires test-first discipline for any follow-on changes to
bundler scripts, bundler configuration, or custom esbuild plugin logic.
Contract suites must stay in place and green before changing default build
paths or plugin behaviour.

Required coverage categories:

- Translation outcomes: verify CSS Modules bundling, externals mapping,
  source maps, and production minification output.
- Packaging outcomes: verify copied artefacts under `dist/app/` and CLI
  artefact shape (including shebang integrity).
- Bespoke plugin validation: add deterministic unit tests for each custom
  esbuild plugin path (resolve/load/copy/ignore behaviour and diagnostics).

Follow `docs/execplans/replace-webpack-babel-with-esbuild.md` for migration
ordering and milestone gates.

### Main-process evaluation order

The app build emits CommonJS, so Node evaluates a `require` as soon as it is
reached, and the importing module's own body resumes only afterwards. A module
that reads the configuration while its body runs therefore observes whatever
`config.setup()` has done so far, and every import of it inherits that timing.

Two modules read the configuration at module scope: `app/plugins.ts` resolves
the plugin and local-plugin lists, and `app/session.ts` reads `useConpty`. The
entry point, `app/index.mts`, calls `config.setup()` before importing
`./start.js` so both see an initialized configuration.

Keep it that way. Moving the setup call into `app/start.ts` cannot work: every
statement in that file runs after its own import block, which reaches both
modules. A module that needs configuration at load time should instead read it
inside the function that uses it, which removes the dependence on import order
altogether and is the preferred shape for new code.
`test/unit/app-startup-order.test.ts` guards the entry-point ordering.

## Electron runtime alignment

When upgrading Electron, keep runtime and native-module rebuild settings
aligned in the same change:

- Update `devDependencies.electron` in `package.json`.
- Align `@types/node` in `package.json` to the bundled Node.js major for the
  target Electron release.
- Bump the fallback target version in `bin/rebuild-node-pty.mjs`.
- Adjust `app/package.json` if runtime dependencies (for example, `node-pty`)
  need a compatibility bump for the new Electron Application Binary Interface
  (ABI).
- If CI rebuilds native modules, align `.github/workflows/nodejs.yml`
  `NODE_VERSION` and any architecture-specific Node bootstrap downloads to the
  same Node.js major family.
- Run `bun install` to validate snapshot generation, `install-app-deps`, and
  `node-pty` rebuilding before running the remaining gates.
- The installation pipeline intentionally invokes
  `node bin/copy-node-modules.mjs` during postinstall. Bun remains the default
  runner elsewhere, but Node's native copy path is currently the stable option
  for mirroring large `node_modules` trees on Linux/Windows Subsystem for Linux
  (WSL) after `install-app-deps`.

Current repository runtime baseline after roadmap item `1.4.13`:

- `electron` and `electron-mksnapshot`: `^40.2.1`
- `@types/node`: `^24.10.12`
- CI workflow `NODE_VERSION`: `24.11.1`

CI Python/node-gyp baseline after roadmap item `1.4.15` macOS scope:

- In CI jobs that prepare native-module builds, create a per-job Python virtual
  environment for node-gyp bootstrap packages instead of running system-level
  `pip install`.
- Install `pip`, `packaging`, and `setuptools` inside that virtual environment,
  then set `PYTHON` and `npm_config_python` to the virtual-environment
  interpreter path for the install/rebuild steps that need node-gyp.
- Keep `npm_config_node_gyp` aligned to the workspace `node-gyp` entrypoint in
  the same job, so Python and node-gyp resolution stay deterministic.
- Run this isolated Python bootstrap before `bun install`; this keeps hosted
  macOS lanes compliant with Python Enhancement Proposal (PEP) 668
  (`externally-managed-environment`) and avoids host-level Python mutation.

Linux runtime reliability baseline after roadmap item `1.4.15` Linux scope:

- Linux ARM CI coverage is Linux aarch64 only; do not reintroduce armv7
  (`armv7l`) lanes or release artefact targets.
- Prefer native ARM runners for Linux aarch64 CI lanes instead of emulated
  copy-to-image flows, which previously failed with disk-exhaustion errors.
- Keep Linux dependency installation shared via
  `.github/actions/install-linux-e2e-runtime-deps/action.yml` so fast-lane and
  deep-lane jobs stay in sync.
- Before running `bun install` on Linux aarch64 CI lanes, provision
  `qemu-x86_64-static`, add the `amd64` dpkg architecture, and install the
  required x86_64 runtime libraries (`libc6`, `libstdc++6`, `libgcc-s1`,
  `libglib2.0-0`, `libexpat1`, and `libpcre2-8-0`) so Electron's x64
  `mksnapshot` and `v8_context_snapshot_generator` binaries can run.
- On Ubuntu arm runners that default to `ports.ubuntu.com`, use explicit apt
  source entries (`ports` for `arm64` and `archive.ubuntu.com` plus
  `security.ubuntu.com` for `amd64`) before installing `:amd64` packages.
  Otherwise, apt tries to resolve `amd64` indexes from `ports` and fails with
  `404 Not Found`. Keep this source pinning for all later apt invocations in
  the same job after adding `amd64`; the Linux dependency installation action
  now applies it automatically when it detects an Ubuntu arm64 host with
  `amd64` multiarch enabled.
- The shared Linux dependency installation action resolves the
  Advanced Linux Sound Architecture (ALSA) runtime package by availability
  (`libasound2t64` on newer Ubuntu releases, `libasound2` on Ubuntu 22.04) so
  the same workflow configuration works across Jammy and Noble runners.
- After provisioning amd64 runtime packages on Linux aarch64 CI lanes, export
  `QEMU_LD_PREFIX=/` so Quick Emulator (QEMU) resolves x86_64 shared libraries
  from the host multiarch rootfs.
- For Linux aarch64 CI lanes, set `SKIP_V8_SNAPSHOT=1` during `bun install` so
  snapshot generation cannot stall install for hours under emulation.
- For Linux aarch64 CI lanes, set `SKIP_NODE_PTY_REBUILD=1` during
  `bun install` so the lane does not hang in long-running `node-gyp` Electron
  header extraction for `node-pty`; keep `npm_config_node_gyp` and Python
  toolchain wiring in place for the remaining native-module install steps.
- When Linux aarch64 CI lanes package artefacts after install-time snapshot
  skipping, set `SKIP_V8_SNAPSHOT_COPY=1` for the packaging step, so CI uses
  Electron's default snapshots instead of waiting on arm64 custom snapshot
  generation that can stall under QEMU.
- For local Linux aarch64 validation where snapshots are still required, set
  `SKIP_X64_V8_SNAPSHOT=1` to avoid generating the additional x64 snapshot pass
  under QEMU.
- For Linux aarch64 native-module rebuild reliability, run `bun install`
  before other gates and keep `npm_config_node_gyp` pointed at the workspace
  `node-gyp` entrypoint in CI jobs that rebuild native modules.

### RPM packaging baseline on RPM 6 hosts

Ubuntu 26.04, and therefore the current `ubuntu-latest` runner, ships RPM 6.
RPM 6 ignores the legacy `BuildRoot:` spec tag, so rpmbuild reads its own
default buildroot instead of the directory fpm staged the payload in, finds no
files, and aborts. fpm only passes `--buildroot` from 1.16.0 onwards, so Linux
package builds keep:

- `Gemfile` and `Gemfile.lock` pinned to fpm 1.16.0, installed with the Bundler
  version recorded under `BUNDLED WITH` in the lock file.
- `USE_SYSTEM_FPM=1` in the build job, so electron-builder uses that binstub
  instead of downloading its own bundled fpm 1.9.3.
- No explicit `rpm.compression` in `electron-builder.json`; fpm's gzip default
  is accepted by RPM 6.

Windows runtime reliability baseline after roadmap item `1.4.15` Windows scope:

- Keep Windows CI on `windows-2022` (x64) in the shared build matrix and run
  Windows install in a dedicated workflow step. This retains Visual Studio 2022
  until Electron's node-gyp recognizes the Visual Studio 2026 toolchain used by
  `windows-latest`.
- Run `.github/scripts/setup-node-gyp-python.sh`
  `"$RUNNER_TEMP/node-gyp-python"` before `bun install`, then set `PYTHON`,
  `npm_config_python`, and `npm_config_node_gyp` from step outputs for the
  install step.
- Windows CI run `22405749378` (2026-02-25) exposed a native rebuild failure in
  `Install (Windows)`: `bun install` can fail with
  `Executable not found in $PATH: "node-gyp.cmd"`.
- Mitigate this Windows-only failure mode by running
  `bun install --ignore-scripts` before the full `bun install`, then prepending
  `node_modules/.bin` to `PATH` so `node-gyp.cmd` is available during native
  rebuild.
- Do not use `npm install` for this bootstrap in this repository: npm can fail
  early on the repository override graph (`Override without name`) before Bun
  install starts.
- After the scriptless Bun bootstrap, ensure `node_modules/.bin/node-gyp.cmd`
  exists. Bun's Windows package shim can expose `node-gyp` without the `.cmd`
  wrapper; create a minimal `node-gyp.cmd` launcher that delegates to
  `..\node-gyp\bin\node-gyp.js` before running `bun install`.
- For Windows install, map `TMP`, `TEMP`, and `npm_config_tmp` to
  `${{ runner.temp }}` so `node-gyp` extraction uses a deterministic writable
  path instead of the short-name `%LOCALAPPDATA%` alias.
- `bin/download-mksnapshot.js` now retries transient artefact download failures
  (for example, `ECONNRESET`, timeout/DNS errors, and 5xx/429 responses) with
  exponential backoff before failing the installation.
- Tune retry behaviour with `MKSNAPSHOT_DOWNLOAD_RETRY_ATTEMPTS` (default `4`)
  and `MKSNAPSHOT_DOWNLOAD_RETRY_DELAY_MS` (default `1000`) when debugging
  unstable network environments.
- Keep `npm_config_node_gyp` in the forward-slash form used by the
  `Install (Windows)` step in `.github/workflows/nodejs.yml`:
  `${{ github.workspace }}/node_modules/node-gyp/bin/node-gyp.js`. Preserve
  this forward-slash `npm_config_node_gyp` value to avoid introducing
  path-separator regressions.
- Keep `bin/rebuild-node-pty.mjs` running node-gyp through the Node executable
  (`NODE` environment variable when present, otherwise `node` on `PATH`), not
  `process.execPath`. CI runs this script via Bun; invoking node-gyp with Bun
  can trigger Windows header-extraction `EINVAL` failures.
- Keep repository script/config text files normalized to LF in
  `.gitattributes` for every extension checked by Biome (`*.json`, `*.jsonc`,
  `*.js`, `*.cjs`, `*.mjs`, `*.mts`, `*.ts`, `*.tsx`, and `*.css`). Windows
  checkout can otherwise convert those files to CRLF and trip `make lint`/Biome
  formatting checks. Windows CI run `39834593952` (2026-10-22) failed this way
  on `app\index.mts`: the rules covered `*.mjs` but not `*.mts`, so the only
  `.mts` file in the repository checked out as CRLF even though its committed
  blob was LF-clean. When adding a file with an extension absent from
  `.gitattributes`, add the rule in the same change.
- Windows aarch64 CI is currently blocked by upstream Bun distribution support.
  Evidence (captured 2026-02-25): latest Bun release `bun-v1.3.9` (published
  2026-02-08) includes `bun-windows-x64*` assets and no Windows arm64 asset.
- Mitigation and ownership are tracked in `WINARM64-001` in
  `docs/tracking-issues.md` (issue:
  [#35](https://github.com/leynos/velocetty/issues/35), owner: `@leynos`).
  Re-evaluate lane enablement when a Bun release publishes a Windows arm64
  artefact and `setup-bun` supports it.

When preparing future Electron upgrades, update these anchors together and
avoid merging partial baseline updates.

## GPU fallback launch switch

Use the `VELOCETTY_DISABLE_GPU` environment variable when debugging renderer
issues caused by problematic GPU drivers:

```bash
VELOCETTY_DISABLE_GPU=1 bun run app
```

When this switch is enabled, the main process disables hardware acceleration
before Electron readiness and applies software-rendering Chromium flags.

## Chromium startup log noise suppression

Electron 40 on Linux can emit repetitive Chromium DBus startup alerts during
local runs, including transient `StartTransientUnit` scope collisions. The app
now sets Chromium `log-level=3` at startup by default to suppress this known
noise.

Use environment variables to adjust this behaviour:

- `VELOCETTY_SUPPRESS_CHROMIUM_ERROR_LOGS=0 bun run app`
  keeps Chromium error logs enabled.
- `VELOCETTY_CHROMIUM_LOG_LEVEL=2 bun run app`
  overrides the default Chromium log level used for suppression.
- `VELOCETTY_GPU_DIAGNOSTICS=1 bun run app`
  emits GPU launch diagnostics in stdout.

## React version alignment

The renderer runtime depends on React in both the root `package.json` and the
packaged app manifest in `app/package.json`. When upgrading React, update both
manifests in the same change and keep the app manifest on exact versions to
avoid duplicate React instances in plugins. React 19 requires aligning
`react-redux` 9.x with `redux` 5.x, plus matching `@types/react` and
`@types/react-dom` versions in `package.json`.

## React component composition and translation patterns

## Formatting and linting

`make fmt` and `make check-fmt` run `mdtablefix` (version 0.6.1, the same
release CI installs); `bun install` does not provide it, so install it once with
`cargo install --locked mdtablefix --version 0.6.1`. `make fmt` also runs
`markdownlint-cli2`, which CI provides through its GitHub action; locally,
install it with `bun install -g markdownlint-cli2` so it is on `PATH`.

Biome owns formatting and general lint rules. Oxlint adds the recommended
Unicorn and `ai-deslop` rule sets; `make lint` runs both linters and the
package boundary check. The exact rule list, pins, and the documented `null`
exception are recorded in [ADR 006](adrs/adr-0006-oxlint-plugin-strategy.md).

Run the standard gates before opening a pull request:

- `make check-fmt`
- `make lint`

When changes affect command/transport runtime seams or dependency baselines,
run the full release gate set in this order:

- `bun install`
- `make build`
- `make check-fmt`
- `make lint`
- `make test`

When documentation changes, also run:

- `bunx markdownlint-cli2 "docs/**/*.md"`
- `nixie --no-sandbox`

## Vulnerability auditing practice

Supply-chain changes must include a vulnerability scan pass before merge:

- Run `bun install` first, so audit output reflects the current lockfile and
  postinstall build graph.
- Generate a human-readable advisory report with `bun audit`.
- Verify there are no `critical`, `high`, or `moderate` advisories with
  `bun audit --audit-level=moderate`.
- Produce machine-readable evidence with
  `bun audit --json --audit-level=moderate` when logs or follow-up automation
  require it.

Roadmap item `1.4.2` is satisfied only when the moderate-threshold audit run is
clean. If remediation requires dependency overrides, keep overrides in
`package.json` and re-run the full gate sequence before marking work complete.
For the current Electron 40 toolchain (`electron-builder@24.x`), keep `ajv`
aligned with `@develar/schema-utils` and `ajv-keywords@3` by pinning it to
`6.14.0`; moving back to Ajv 8 without upgrading that stack will break
`bun install` during postinstall. Follow the
[Electron runtime alignment](#electron-runtime-alignment) section above for the
canonical packaged dependency mirror command: `node bin/copy-node-modules.mjs`.

## Type checking

Type checking runs via `tsgo` and the shared `tsconfig.typecheck.json` project:

- `make typecheck`
- `bun run check:types`

`tsgo` 7.0.0-dev.20260128.1 supports `--build`, `--watch`, `--pretty`,
`--preserveWatchOutput`, and `--project`; the `dev` and `build` scripts rely on
those flags.

### Terminal and plug-in contracts

`make typecheck` compiles `test/unit/xterm-compile-contracts.test.ts` against
the plug-in interface in `typings/hyper.d.ts`. The assertions require
`TermProps` to expose the scoped `Terminal`, `FitAddon` and `SearchAddon`
types, each nullable. Both font weights use `FontWeight`. The Windows PTY
option accepts `IWindowsPty` or `undefined`. A runtime test alone cannot detect
a change to these declarations.

### Local gates do not cover the whole build surface

`make typecheck` and `make lint` both compile `tsconfig.typecheck.json`, which
inherits `strict: true` and `useUnknownInCatchVariables: true` from
`tsconfig.base.json` and relaxes only `noUncheckedIndexedAccess`,
`noPropertyAccessFromIndexSignature`, `exactOptionalPropertyTypes`,
`noImplicitOverride`, and `verbatimModuleSyntax`. It includes `app/`, `lib/`,
`cli/`, `typings/`, `shared/src/`, and `test/`.

Those remaining relaxations are a measured ratchet, not an oversight. Turning
every base flag on was tried against the same tree and reported 408 errors
across 69 files; `noUncheckedIndexedAccess` alone accounts for most of them,
because `seamless-immutable` maps an immutable record to an index access that
yields `T | undefined`. Strict nullability, which is now on, is what catches
the defects that matter: a lookup that can miss, a callback that can be absent,
and a `catch` binding that is `unknown`. The optional-property and index-access
flags are the next step on the ratchet, one directory at a time.

Four production projects therefore fall outside every local gate:

| Project        | Command                                | Strictness           |
| -------------- | -------------------------------------- | -------------------- |
| `shared/`      | `bun run build:shared`                 | `tsconfig.base.json` |
| `frontend/`    | `bun run build:frontend`               | `tsconfig.base.json` |
| `backend/`     | `bun run build:backend`                | `tsconfig.base.json` |
| `app/` (build) | `bunx tsgo -p app/tsconfig.build.json` | `tsconfig.base.json` |

Table 2: production projects that the local typecheck gate omits.

The esbuild bundle (`build/esbuild/`) and the emitted `CommonJS` interop are
also unchecked locally. A change can pass every local gate and still fail CI,
which is what strict mode catches: a `satisfies` registry that loses its
literal key type rejects a dynamic index, a lookup that can miss needs the
guard strict nullability demands, and a `verbatimModuleSyntax` import needs the
`type` modifier.

The `test/` tree *is* checked, by the typecheck project above. It joined that
project because the unit runner strips types instead of checking them, so the
tree had been compiled by nothing at all — a gap that had already allowed a
test double whose shape did not match the contract it stood in for.

Run the omitted projects before pushing a change that touches `shared/`,
`frontend/`, `backend/`, or `app/`:

- `bun run build:packages`
- `bunx tsgo --project app/tsconfig.build.json`

One accepted cost follows from this arrangement. `shared/src/` is typechecked
twice, once relaxed and once strict, so a fix that satisfies the strict project
stays valid under the relaxed one.

## Tests

### Unit tests (Bun)

Unit tests run under Bun's built-in test runner. Use one of the following:

- `bun run test:unit`
- `bun test test/unit`
- `bun run test:coverage` (writes text output and an LCOV (line coverage)
  report under `coverage/`)
- `make coverage`
- For roadmap item `9.1.1`, run focused coverage with:

  ```bash
  bun test --coverage \
    test/unit/command-registry.test.ts \
    test/unit/command-registry-validation.test.ts \
    test/unit/context-key-service.test.ts \
    test/unit/runtime-plugin-settings.test.ts
  ```

  Until Bun branch-threshold enforcement is wired for this repository, use the
  current codebase target from `docs/velocetty-hyper-codebase.md` §6.6.7.2 as
  the local pass/fail basis for touched core modules: at least 60% line
  coverage and 50% function coverage as the Bun-reported proxy for the
  documented 50% branch target.

`make test` executes the shared unit suite through `bun run test:unit:run`,
which runs with `--concurrent` (maximum concurrency) as the default. Roadmap
item `9.3.1` removed the dedicated bootstrap-process quarantine by moving
renderer bootstrap assertions behind injected seams instead of file-scope
module mocks; roadmap item `9.3.2` removed the serialized guardrail from the
default local and CI unit gate; and roadmap items `9.3.3` through `9.3.7`
hardened test-suite isolation so explicit concurrency can be the default.

When checking for order-dependent regressions, replay the unit suite with fixed
seeds and explicit concurrency:

```bash
bun test --concurrent --randomize --seed 2444615283 test/unit
bun test --concurrent --randomize --seed 1337 test/unit
bun test --concurrent --randomize --seed 20260306 test/unit
```

To obtain a serialized reproduction path while diagnosing a suspected
cross-file race, use one of the explicit diagnostic scripts instead of changing
the default gate:

```bash
bun run test:unit:serialized
bun run test:unit:serialized:shuffled
```

For focused stress testing of specific suites under explicit concurrency, use
targeted runs:

```bash
bun test --concurrent \
  test/unit/rpc-client.test.ts \
  test/unit/term-report-renderer.test.ts
```

This command supplements the default `make test` path and the seeded randomized
reruns above.

For roadmap item `9.3.4` and similar filesystem-fixture isolation work, use a
focused explicit-concurrency stress run against the directory-bootstrap helper
suite:

```bash
bun test --concurrent test/unit/ensure-directory-path.test.ts
```

Keep temporary-directory ownership and teardown scoped to each test, either
directly in the test or via a helper that returns per-test cleanup, so
ownership is not shared. Do not use a shared file-scope cleanup queue for
temporary roots in suites that must survive explicit `--concurrent` runs.

For roadmap item `9.3.5` and similar snapshot/bootstrap or CLI-config isolation
work, use a focused explicit-concurrency stress run against the snapshot and
CLI behaviour suites:

```bash
bun test --concurrent \
  test/unit/v8-snapshot-util.test.ts \
  test/unit/cli-api-behaviour.test.ts
```

Keep snapshot/bootstrap state isolated from `globalThis` during unit tests.
Prefer explicit bootstrap helpers that accept a test-owned runtime host and
return a restoration handle for any patched module loader state, so each test
can clean up the loader it installed without relying on file-scope teardown.

For CLI-config tests, do not share file-scope mutable mock state, shared
`process.env` mutation, or module-scope config-path capture across tests.
Prefer a per-test API factory with injected filesystem, registry, and
environment state so explicit `--concurrent` runs keep request history,
config-path resolution, and parsed-plugin state isolated per test instance.

For roadmap item `9.3.6` and similar concurrency-hotspot cleanup, use a focused
explicit-concurrency stress run against the remaining long-lived mock and
global hotspots:

```bash
bun test --concurrent \
  test/unit/runtime-tab-provider-registration.test.ts \
  test/unit/command-registry-compat.test.ts \
  test/unit/config-import-json5.test.ts
```

Suites that must survive that probe must not rely on `afterAll(...)` to tear
down `mock.module(...)` registrations, temporary `window` installs, or other
process-global shims. Prefer per-test harness helpers that either return a
cleanup callback or accept injected dependencies directly. When a module under
test captures transport, config, or filesystem state at module scope, add the
smallest behaviour-preserving factory seam needed, so tests can provide
test-owned dependencies without long-lived module mocks.

`mock.module(...)` is scoped to the whole test process, not to the file that
called it. A registration therefore stays in force for every file that runs
after it, and a later registration for the same specifier replaces it. Two
consequences follow:

- **A double must be faithful.** Answer every export the real module has, not
  only the ones this suite reads, because another suite may import the module
  next. An `app/package.json` stub carrying only `{version}` breaks
  `app/index.mts`, which default-imports the metadata object; an `app/config`
  stub carrying only `{setup}` breaks any importer that reads
  `getDefaultProfile`.
- **File order must not matter.** Claim the modules a suite depends on at
  module scope so an earlier suite's registration cannot decide its behaviour.

`test:unit:run` passes `--isolate` for this reason: Bun then gives each file a
fresh global object and mock registry, so the hazard cannot recur, at a cost of
a few seconds across the full suite. Without it, whether a leak bites depends
on the interleaving Bun chooses, which differed between the Windows build and
the Linux and macOS builds of the same commit.

For roadmap item 9.3.7 and similar timer/logger-dependent module work, use
injected seams instead of process-global mutations:

- Pass timer implementations (`setTimeout`, `clearTimeout`, `setInterval`,
  `clearInterval`) through component props or function options rather than
  replacing `globalThis` methods.
- Pass logger implementations (`console.error`, etc.) through function options
  rather than replacing `console` methods.
- Keep global fallbacks for production code when seams are not provided.
- Test with explicit `--concurrent` stress runs to verify isolation:

  ```bash
  bun test --concurrent test/unit/notification.test.ts
  bun test --concurrent test/unit/updater.test.ts
  ```

Suites that rely on timer or logger seams must not mutate global state during
test execution; instead, provide test-doubles through the module's public
interface.

For the command dispatcher suites, use the focused explicit-concurrency stress
run:

```bash
bun test --concurrent test/unit/command-dispatch/
```

Those suites inject in-memory fakes for the five dispatcher ports instead of
mocking modules, so the directory is safe under explicit concurrency. Property
tests set their own run counts and per-test timeouts.

### Runtime smoke harness

Use the [scoped 6.0 add-on check](#scoped-60-add-ons) for the application. The
standalone xterm.js 6 fixture is a separate manual check. Prepare the locked
Electron install, `xvfb-run` and a staged Linux application built for the
pinned Electron ABI. Follow the
[xterm runtime smoke procedure](xterm-runtime-smoke.md) to install
`@xterm/xterm@6.0.0` and `@xterm/addon-webgl@0.19.0` with `--ignore-scripts`
inside `target/fixture` and build the bundle. Use a clean profile for each run.
The first command checks DOM and WebGL in isolation. The second uses its own
disposable profile to check Bash startup, PTY resize and shell exit.

```bash
(
  set -eu
  profile=$(mktemp -d "$PWD/target/profile.XXXXXXXX")
  timeout 150 xvfb-run -a node_modules/electron/dist/electron \
    --no-sandbox --user-data-dir="$profile" --use-angle=swiftshader target/fixture/main.mjs
  timeout 135 xvfb-run -a bun test/runtime-smoke/packaged.ts "$PWD/dist/linux-unpacked/hyper"
)
```

#### Scoped 6.0 add-ons

`test/runtime-smoke/addons.ts` checks the application's 6.0 DOM renderer. It
requires the built Electron entry `dist/app/e2e-entry.mjs`, the locked Electron
binary, Python 3 and Xvfb on Linux. Prepare the entry and run the same check as
the Linux fast lane.

```bash
bun run test:e2e:prepare
bun run test:e2e:runtime-smoke
```

See the
[xterm 6.0 procedure](xterm-runtime-smoke.md#scoped-60-application-checkpoint)
for the checks and their limits.

#### Rapid PTY redraws

Follow [Real Electron terminal replay](#real-electron-terminal-replay) to build
`dist/app/e2e-entry.mjs` and install `node_modules/electron/dist/electron`.
Install Xvfb, `python3`, `icewm`, DejaVu Sans Mono and Bitstream Vera. The
`rapid-cli.ts` launcher sets `RUN_E2E=1` and uses `test/replay/fonts.conf`. Set
`OUT` to a new scratch evidence directory for this single pass.

```bash
(
  : "${OUT:?Set OUT to a new scratch evidence directory}"
  mkdir -p "$OUT" || exit 1
  for mode in visible hidden minimized over-pool; do
    mkdir -p "$OUT/$mode" || exit 1
    nice -n 15 python3 test/replay/bounded_xvfb.py 130 sh -ec \
      'icewm >/dev/null 2>&1 & exec bun --no-install test/runtime-smoke/rapid-cli.ts "$1" "$2"' \
      rapid "$OUT/$mode" "$mode" > "$OUT/$mode/run.log" 2>&1 || exit 1
  done
)
```

In `test/runtime-smoke/`, `rapid-cli.ts` starts an isolated Electron app.
`parseRapidArguments` in `rapid-arguments.ts` accepts a directory and an
optional mode (`visible`, `hidden`, `minimized` or `over-pool`). The default is
`visible`. Any extra argument, even an empty one, fails before launch.

The driver keeps surface control, observation and report assembly separate.
Only the Electron adapter accesses the page. The comparison and report builder
consume observations without accessing a browser or writing files.

- `rapid-run.ts` wires `runRapidReplay`, `runRapidTrial` and `driveBurst`.
  It applies `requireRapidMatch` after `persistTrial` writes the four frames
  and report through `RapidArtifactSink`. The launcher supplies package
  versions. `rapid-trace.ts` defines `rapidTrace` and `requireRapidParserState`.
- `rapid-surface.ts` supplies `hideInExistingTab`, `restoreSurface` and
  `waitForReferencePresentation`. The driver starts the fit wait before
  restoring a hidden pane and awaits it after the parser barrier.
- `rapid-capture.ts` supplies `readCapture`, `screenBounds` and `runtimeSample`.
  `rapid-observation.ts` checks the blank start with `requireDistinctStart` and
  compares frames with `compareRapidCaptures`. `rapid-report.ts` exposes
  `buildRapidReport` for pure report assembly.
- `rapid-image.ts` maps glyphs with `cellBounds` and checks the supplied text
  with `requireRapidGlyphs`. `decodeRapidPng` in `rapid-png.ts` uses
  `readRapidPngParts` in `rapid-png-container.ts`, `readRapidPngHeader` in
  `rapid-png-header.ts` and `decodePngPixels` in `rapid-png-pixels.ts`.

Run `bun test --isolate test/unit/runtime-rapid*.test.ts` for the driver and
comparison checks. Only the live recipe above exercises real Electron
presentation and PTY delivery. See the
[measurements and timing limits](xterm-runtime-smoke.md#short-xterm-53-rapid-pty-comparison).

### Terminal resize and selection

In `lib/components/term.tsx`, wrap each synchronous fit or resize with
`resizeWithSelection` from `lib/utils/resize-selection.ts`. This includes the
initial fit of a cached terminal, `fitResize()` and explicit `resize()` calls.
The wrapper releases its temporary markers even when fitting throws.

In `lib/utils/resize-selection-record.ts`, `capture` records the selected cells
and their enclosing logical lines. `restoredRange` requires the same active
normal buffer, matching text and verifiable marker positions. Restore only
after the row count changes and xterm has cleared the selection. A surviving or
replacement selection always wins. Skip ambiguous rectangles, trimmed anchors
and partial wrap chains whose boundaries cannot be verified. At a fixed width,
a partial range can survive if its whole chain still matches.

The regression examples live in `test/unit/resize-selection.test.ts` and
`test/unit/resize-selection-ranges.test.ts`. The generated cases in
`test/unit/resize-selection.property.test.ts` cover marker and range changes.
`test/unit/term-resize-selection.test.ts` exercises all three component paths.
See [terminal scale measurements](terminal-scale.md) for the packaged checks.

### Linux HiDPI baseline

Use a Linux desktop with Bash, Bun, `xprop` and a Wayland compositor. Run
`bun run test:e2e:prepare` first. Set `OUT` to a private evidence directory.
Run a separate launch for each combination of backend and renderer. Each output
subdirectory must be new. The driver creates it exclusively. After resizing the
window, `measure.ts` awaits `waitForFit` before capture. A PTY mismatch reports
a byte count and digest. In `test/replay/contexts.ts`, `drawingBuffers(page)`
returns the physical dimensions of each live drawing buffer. Await
`liveContexts(page)` to count those buffers. The driver supplies the workspace
xterm version to `report.ts`. Electron handles PNG conversion in `codec.ts`.
Reference validation and noise thresholds live in `decision.ts`.

The display checks in `test/replay/hidpi/` separate observation from the
decision about what the evidence establishes.

- `display-query.ts` reads the Electron window and mounted terminal pane.
  It returns display dimensions, zoom, canvases and drawing buffers without
  changing the window or pane.
- `x11-ownership.ts` checks the native handle against the Electron process
  ID. A failed lookup returns unavailable ownership.
- `wayland.ts` reads Electron's standard error stream and retains bounded
  evidence of buffer attachment, scales and protocol versions. It cannot
  recover messages emitted before subscription.
- In `display-policy.ts`, `backendFor` identifies X11 from a matching owner
  with no Wayland attachment. An attachment with a foreign or absent X11 handle
  identifies Wayland. Missing ownership evidence or contradictory observations
  yield `unconfirmed`. The `rendererFor` function identifies WebGL from one
  active drawing buffer and Canvas from a text layer with no active buffer.
  Other combinations are `unconfirmed`.

The live measurement owns the Wayland subscription for the lifetime of the
trial. It waits for the terminal to fit before writing the fixture and mounts
the font sample only after capturing the terminal. These steps stay together
because they depend on the same running Electron window. The report builder
uses completed observations and performs no file or display operations.

```bash
bun test/replay/hidpi/run.ts "$OUT/default-canvas" default canvas
bun test/replay/hidpi/run.ts "$OUT/wayland-webgl" wayland webgl
```

The driver accepts `default`, `x11` or `wayland` and `canvas` or `webgl`. In
the same directory, `launch.ts` configures the disposable profile, `display.ts`
inspects surface and renderer evidence, `grid.ts` checks terminal contents and
`raster.ts` compares captured pixels. The `compareText` function in
`test/replay/hidpi/surface.ts` checks the 2× text surface in the first eight
terminal rows, excluding window chrome and the SIXEL tile. Run
`bun test test/unit/hidpi-archive.test.ts` to verify the archived evidence. The
driver records a separate browser font sample in `fonts.json`. This measures
browser font resolution for the sample, not each canvas glyph. `report.ts`
validates the delivered bytes and builds the report from the observations.

- Set `HIDPI_EXECUTABLE` to the absolute packaged executable path to replace
  the development entry.
- Set `HIDPI_FORCE_SCALE` to `1` or `2` only for synthetic scale controls.
- Set `HIDPI_FONT` to a locally installed family for matched trials. Inspect
  `fonts.json` for the browser sample and keep the family fixed across scales.
- Set `HIDPI_SWIFTSHADER=1` to request software ANGLE rendering.
- Set `HIDPI_REFERENCE_1X` to a comparable 1× run directory when checking
  whether a 2× trial rejects a doubled bitmap.
- Set `HIDPI_HOST_CAPTURE=1` to request an external capture of the disposable
  window. Follow the [HiDPI baseline procedure](hidpi-baseline.md) to supply
  the image and interpret the observations.

For the optional zoom cycle, prepare the Linux baseline above, use a disposable
display session and a fresh output directory, and select a renderer supported
by the executable. Set `HIDPI_SCALE_CYCLE=1`. The driver runs
`test/replay/hidpi/turnover.ts` after the baseline capture. It changes zoom
four times on the same PTY and verifies the selected sentinel.
`test/replay/hidpi/scale.ts` checks device geometry and compares glyph crops
against a resampled stale control.

The retained [scale evidence](evidence/hidpi-scale/) has `dom/` and `webgl/`
directories. Each contains `scale-cycle.json` from the unmodified build,
`scale-fixed.json` from the guarded comparison, the two scale crops and
`scale-stale.png`. See the
[reproduction commands](terminal-scale.md#run-the-existing-replay-driver).

### Real Electron terminal replay

The [xterm 5.3 baseline](baud-to-the-bone-baseline.md) records the pinned CC0
trace, calibration and qualification limits. Install locked dependencies and
build the Electron end-to-end entry and Electron native modules. Use Bash, Bun,
Xvfb (`xvfb-run`), DejaVu Sans Mono and the reference fallback, Bitstream Vera
Sans. The replay-only Fontconfig rules disable LCD subpixel colouring because
the virtual screen has no physical subpixel layout. RGB subpixel rendering
changes the checkpoint pixels even when glyph names and terminal cells match.
The rules leave the desktop and normal application launches unchanged.

The replay entry point in `test/replay/run.ts` owns the application lifetime.
`cli.ts` supplies the profile seed and adapters. `replay-profile.ts` launches
Electron and removes the profile if launch fails. `replay-passes.ts` runs the
selected pass. `replay-visible.ts` validates delivered prefixes and assembles
the visible report using package versions supplied by the CLI. `replay-soak.ts`
collects timing and memory for each repeated cycle. `run-evidence.ts` writes
evidence independently of the observer callbacks. The caller groups launch,
fixture, clock, PTY and evidence adapters by purpose and supplies dependency
versions as configuration. The PTY completes its shell handshake before
installing the terminal probe. The visible pass receives the reference visual
environment, checkpoint reader, delivery and browser operations from the
runner. The evidence writer replaces the progress file by renaming a completed
temporary file. A delivery mismatch therefore leaves the captured parser state
available. Fault controls run separately after comparison and before the
assembled report is saved.

`recovery-driver.ts` drives the surface and PTY through browser ports. For each
of eight restore frames, the driver waits for a paint and calls the
single-frame reader in `presentation.ts`. The driver waits for
`recovery-observer.ts` to save the sample and record the restore stage before
starting the next iteration. `recovery.ts` composes those observations into a
report and checks the verdict.

The Linux aarch64 job installs `fontconfig` and `ttf-bitstream-vera` during x64
snapshot sysroot preparation. These host packages let the replay checks resolve
the calibrated Bitstream Vera Sans face. They are independent of the amd64
libraries needed to run the snapshot tool under QEMU. See
[the package-backed installation](installing-aarch64.md).

The mounted page owns `__baudProbe` only while the pass runs. It records write
callbacks and frame intervals against a browser clock. Tests can supply a
sequence of timestamps. Teardown restores the original xterm writer and stops
frame sampling before closing Electron. The caller supplies the locale to
`metrics.ts`. A missing window fails the query instead of reporting a zero
viewport.

Keep `test/replay/fixtures/synthetic-v1/trace.bin` binary through the rule in
`.gitattributes` so that Git preserves every byte.

Run the harness through the Linux Python 3 supervisor. Set `REPORT` to a fresh
absolute scratch evidence directory. The offline command uses `unshare` and
`ip` to enable loopback alone for local Playwright communication.

```bash
(
  set -eu
  : "${REPORT:?Set REPORT to a new scratch evidence directory}"
  export REPORT
  unset WAYLAND_DISPLAY
  python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/short"
  python3 test/replay/bounded_xvfb.py 800 bun test/replay/run.ts "$REPORT/long" --soak
  unshare -Urn sh -c '
    ip link set lo up && ip -br a &&
      python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/offline"
  '
)
```

For the
[scoped 5.5 fallback comparison](xterm-runtime-smoke.md#built-in-dom-fallback-on-scoped-55),
choose `trace dom` or `trace webgl`. The `loss` pass requires `webgl` because
it starts with a live WebGL context.

```bash
python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/dom" trace dom
python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/webgl" trace webgl
python3 test/replay/bounded_xvfb.py 130 bun test/replay/run.ts "$REPORT/loss" loss webgl
```

Run the manual recovery modes on a separate 640 × 480, 24-bit X display managed
by IceWM so that minimization changes the actual window state.

```bash
(
  set -eu
  : "${REPORT:?Set REPORT to a new scratch evidence directory}"
  for mode in hidden minimized over-pool; do
    python3 test/replay/bounded_xvfb.py 130 sh -ec '
      icewm >/dev/null 2>&1 &
      exec bun test/replay/run.ts "$1" "$2"
    ' replay "$REPORT/$mode" "$mode" || exit 1
  done
)
```

Inspect `report.json` for successful measurements, `failure.json` for a
rejected checkpoint and `soak.json` for completed cycles. Each recovery mode
produces its own JSON report, recovered image and reference image. During
recovery, `<mode>-progress.json` identifies the current stage and lists each
completed sample's hash and elapsed time. The harness writes each crop before
replacing the progress file. A parser timeout or failed reference run leaves
the earlier crops in place. Inspect up to eight `<mode>-sample-<index>.png`
files, starting at zero.

Startup failures also leave `failure.json` after the evidence directory is
prepared. This includes fixture read or digest failures, profile seed failures,
and Electron launch failures. A startup failure has no checkpoint progress or
captured frame. The temporary profile is cleaned if its creation completed. An
unwritable evidence directory cannot hold a failure report.

When recovery rejects, `retainContextEvidence` in `recovery-evidence.ts` writes
`<mode>-contexts.json` separately from the crop journal. It retains the initial
reading if available, the bounded delivery and restore series, their running
peaks, and the pairs collected before failure. Check each observation count
before interpreting a zero peak. The file covers exceptions caught by the
harness. Killing the process can prevent it from being written.

The recovery report distinguishes observed live contexts from registrations in
Electron. During over-pool delivery and through restoration, the harness
samples mounted contexts on animation frames. `counts` and `restoreCounts`
retain the first 120 readings per phase. `sampledPeak` includes later readings
and the settled checks. A sampled excess fails the one-slot test. Allocations
between samples can escape detection.

Before starting the foreground reference, the harness requests mounted and
main-process counts concurrently after each pair of paint opportunities. Three
consecutive identical pairs establish a stable observation. Twelve attempts
without stability fail the run. Inspect `pairs` when `telemetryMismatch` is
true. A non-zero `unownedWebGL` counts registrations whose session ID is
missing from every open window. It can explain excess registrations without
establishing that extra live contexts exist.

On 28 December 2026, two IceWM runs per mode on Ibara with SwiftShader matched
the settled foreground cells and pixels. Both split restores showed one mounted
context, two WebGL registrations and one registration without a live session in
all three settled pairs. Hidden and minimized counts agreed. Session exit
removes its registration in `app/ui/window.ts`, but the `info renderer`
listener accepts later reports without checking membership. The observations do
not establish the order of those events.

Two more IceWM runs per mode after the Fontconfig and observation changes
matched the settled cells and pixels. All six sampled at most one live context.
Each settled with one registration and no unowned registrations. The earlier
mismatch is intermittent. Keep checking both counts. The first matching samples
arrived after 524 and 484 ms for hidden windows, 199 and 187 ms for minimized
windows, and 3,027 and 7,641 ms after exceeding the pool. These timings include
contention on the shared host.

The ten-minute repeat on the same host completed 355 cycles in 602.156 seconds.
All 1,420 checkpoints matched on the first picture and each cycle returned its
final sentinel. Across 31,268 frame intervals, p95 was 16.8 ms and the maximum
was 216.7 ms. Keep this software-rendered observation separate from native GPU
qualification.

The harness in `test/replay/` uses these contracts.

- `visible-references.ts` uses `baselineFor` to choose `pictures-dom.json` for
  DOM and `pictures-6.0.json` for WebGL. Its `composeBaseline` pairs each
  picture with the original 5.3 cell signature in `baseline.json`. Only the
  alternate screen accepts a second picture for the hidden cursor. Update the
  appropriate renderer file after reviewing a screenshot change and leave the
  cell signatures unchanged. Run
  `bun test test/unit/replay-visible-references.test.ts` to check the mapping.
- `loss.ts` runs `exerciseLoss` to save fallback captures and cursor states
  during real WebGL context loss and recovery.
- `loss-verdict.ts` compares those captures and states with the expected DOM
  fallback and WebGL recovery evidence.

- `run.ts` supplies the fixture reader, disposable profile factory, clock,
  launcher and console observers at the command-line boundary. It also supplies
  the Fontconfig and renderer utility paths and the PTY file adapter. The
  checkpoint command in `checkpoint-delivery.ts` drives the writer; the queries
  in `checkpoint-read.ts` read terminal state and frames. `compare.ts` verifies
  the delivered prefix and final sentinel after those reads. `run-evidence.ts`
  handles persistence. `buildVisibleReport` and `buildRecoveryReport` combine
  completed measurements, including the font sample, without touching the page
  or opening a debugging session.
- `schedule.ts` splits the trace at parser checkpoints and retains the prior
  deadline when input resumes. In the temporary home, `pty.ts` writes bytes to
  `block` and the schedule to `requests`. Creating `go` releases Bash to run
  `writer.ts`. Bash removes `go` after completion. Read `locale` and
  `emissions` only after that acknowledgement. `protocol.ts` validates the
  count, byte ranges, deadlines and monotonic send times against the
  [timing tolerances](baud-to-the-bone-baseline.md#read-the-evidence). The
  writer starts with auto-install disabled. Keep its imports limited to
  built-ins and the copied files. The driver uses `writer-locale.ts` to check
  locale metadata against its locally installed schema library.
- `visible-verdict.ts` checks the delivered prefix and selects the calibrated
  frame set before capture. It rejects missing, reordered or stale samples
  before the driver publishes the visible report.
- `probe.ts` exposes the installed recorder. `probe-lifecycle.ts` owns
  installation and teardown. `probe-queries.ts` reads frames, cells and write
  acknowledgements. `probe-commands.ts` resets the recorder or deliberately
  corrupts a cell. `probe-handle.ts` releases the renderer handle after each
  operation. In `test/e2e/terminal-restore-probe.ts`, `installTerminalObserver`
  preserves production timing. The restore tests use `capture.install` to add
  the deliberate parser stall.
- `compare.ts` compares state and frame fingerprints independently.
  `presentation.ts` samples crops during delivery and checks the settled image
  against calibrated hashes. The final negative controls mutate the terminal
  only after the visible measurements finish.
- `recovery.ts` samples alongside restore. `pressure.ts` checks the one-context
  limit, restoration and split-pane eviction. `beforeReference` waits for the
  settled readings before the reference replay resets the terminal. CI tests
  the decisions with simulated observations. The IceWM scenarios and ten-minute
  soak are manual. `soak.ts` persists each complete cycle before checking the
  elapsed time.

### End-to-end (E2E) tests (layered strategy)

Linux x64 CI runs `bun install --frozen-lockfile`. Keep `bun.lock` in sync with
`package.json` in the same change. Before lint and unit tests, `make typecheck`
checks the terminal and plug-in contracts described in
[Type checking](#type-checking).

The Linux fast lane includes the bounded real-PTY run from the
[Electron replay baseline](baud-to-the-bone-baseline.md).

End-to-end tests are split into two lanes and require packaged binaries in
`dist/`.

Fast lane (required on pull requests):

- Run `bun run test:e2e:fast` (or `bun run test:e2e`).
- Run `bun run test:e2e:runtime-smoke` on Linux to exercise the
  [scoped 6.0 add-ons](#scoped-60-add-ons).
- Executes Bun-driven smoke checks in `test/e2e/`.
- Runs `test/e2e/baud-replay.e2e.test.ts` on Linux with `RUN_E2E=1`. This
  pinned replay requires a built `dist/app/e2e-entry.mjs`, the Electron binary
  at `node_modules/electron/dist/electron`, Xvfb, DejaVu Sans Mono and
  Bitstream Vera Sans and Python 3. The Linux supervisor terminates the Xvfb
  process group after 115 seconds and reaps detached Electron children before
  the 120-second test limit. CI archives `dist/tmp/root/test/baud-replay` on
  success and failure.
- On macOS and Windows, CI also runs
  `bun test test/e2e-native/window-state.e2e.test.ts` with `RUN_E2E=1`. Inspect
  `test-results/native-chrome/` in the `native-chrome-<runner>` artefact for
  focus, fullscreen, restoration and masked header captures. The upload runs
  even after a failure, so the evidence may be partial.
- Runs `test/e2e/terminal-restore.e2e.test.ts` with
  `test/e2e/terminal-restore-probe.ts` on Linux and macOS. These tests require
  a packaged build and `RUN_E2E=1`. The fast lane sets this flag. See the
  [restore probe procedure](hidden-terminal-probes.md).
- Asserts renderer readiness and fails on critical renderer console errors.
- Supports `E2E_DRIVER=playwright|spawn` overrides; CI defaults to spawn-mode
  markers, with a macOS packaged-launch fallback that accepts missing
  renderer-ready marker output only when the process remains alive through an
  additional stability window bounded by remaining test-timeout budget.
- Supports `E2E_DEBUG=1` for verbose launch logs and `E2E_CAPTURE=1` for
  screenshot capture.

Main-process `[e2e]` markers are single stdout lines, emitted only when the
lane's entry point has installed a printing sink, which it does only when
`RUN_E2E=1`. Bun tests match them with a `waitFor` helper and a description, so
a timeout names the marker that never arrived. Existing markers include
`renderer-ready`, `keybindings-path <path>`, `config-path <path>`,
`config-watcher-ready`,
`keymaps-active status=<applied|kept> window:new=<shortcuts>`, and
`command-executed <command>`.

The E2E entry point in `app/e2e-entry.mts` supplies `startShortcutProbe` with
the required `ports` field of `ShortcutProbeDependencies`. The adapters in
`app/config/e2e-shortcut-probe-ports.ts` provide `readRequestFile`,
`registerCompletionBarrier`, `schedulePoll` and `press`. The press driver
`sendShortcut` in `app/config/e2e-shortcut-driver.ts` dispatches the page
script through DevTools. `readRequests` in
`app/config/e2e-shortcut-requests.ts` returns complete requests and the offset
of any unfinished line. The probe reads immediately and schedules the next poll
only after it has handled every complete line. Stopping the probe aborts the
read and cancels any pending poll. If a keypress is already in progress, the
probe keeps the barrier listener until that press finishes so the renderer can
complete its synchronous call.

The `command-executed` marker is printed by the command handler itself, so it
proves a shortcut ran its command rather than merely that the configuration
declared it. The suite presses a shortcut by appending one chord per line to
the request file named by `VELOCETTY_E2E_PRESS_FILE`. The E2E-only probe at
`app/config/e2e-shortcut-probe.ts` polls that file and dispatches a
`KeyboardEvent` into the page, which is the boundary a real keypress crosses
before it reaches the renderer keymap. While the event is dispatched, the probe
records the commands the renderer sends on the window's command channel, so its
reply names the command *that* press emitted (`pressed`), reports that the
press emitted none (`unbound`), or reports that it found no page to press on
(`rejected`). The redux effects middleware runs a command effect synchronously
inside `dispatchEvent`, so the record covers exactly the press being
dispatched: a command from an earlier press, however late its IPC message
arrives, is attributed to that earlier press or to none. A scenario can
therefore assert both that a binding is gone and that a press ran the command
it expected, without inferring either from a marker count. Completion is
attributed the same way: after the dispatch the page blocks on a synchronous
round-trip to the main process on the probe's own barrier channel, so the
command's handler has run, and the marker it printed is in the output, before
the probe replies. A marker can therefore never arrive after the reply of the
press that caused it, and a count taken around one press cannot be moved by an
earlier press. Execution is attributed by the command message itself: the probe
adds the request's token to the command it captures, and the main-process RPC
listener binds that token only while it dispatches that one command, so a
handler that runs while a later press is in flight still prints the token of
the press that sent it, and a message without a token prints none. A file
replaces standard input because Electron on Windows never delivers piped input
to the main process. The file is read only when `RUN_E2E=1`.

- Keep a marker on one line. Parsing is line-oriented, and a wrapped marker is
  never matched.
- Never log a marker unconditionally; gate it on `RUN_E2E === '1'` so production
  logs stay clean.
- When adding a marker, add the assertion that consumes it in the same change,
  and keep the marker text stable once a test depends on it.
- `test/e2e/keybindings.e2e.test.ts` covers the configuration markers. It needs
  `bun run test:e2e:prepare` first, then `bun run test:e2e:run`, which sets
  `RUN_E2E=1`. Without that variable the suite skips rather than fails.

Deep lane (scheduled and release validation):

- Run `bun run test:e2e:deep`.
- `test/e2e-deep/hidpi.e2e.ts` requires a Linux X11 display. It selects
  `HIDPI_FORCE_SCALE=1`, `HIDPI_SWIFTSHADER=1` and
  `HIDPI_FONT='DejaVu Sans Mono'` and verifies the recorded frame digests.
- Executes Playwright Test under Node.js using
  `playwright.e2e.config.ts` and `test/e2e-deep/`.
- Installs Playwright Chromium on demand before execution.
- Validates the first interaction-path scenario (terminal input and rendered
  output).
- Retains full diagnostics on failures:
  stdout/stderr logs, renderer console logs, screenshots, and traces.
- On pull requests, the Linux job runs only the packaged CSS fidelity check.
  Run `bun run test:e2e:prepare`, then run
  `bun run test:e2e:deep:run renderer-css-fidelity` under `xvfb-run` with a
  1280 × 1024, 24-bit display. The check includes the notification badge,
  search typography, corner radii, keyboard focus and divider geometry. For
  pixel comparisons, account for renderer zoom when converting CSS coordinates
  to full-window image coordinates.
- The full Linux suite runs on schedule, on manual `workflow_dispatch`, and
  on pushes to `master` and `canary`.
- Deep-lane failures on `master` and `canary` are release-blocking.

For screen readers: The following sequence diagram shows fast-lane execution,
including main-process readiness/error markers consumed by Bun E2E assertions.

```mermaid
sequenceDiagram
  actor Dev
  participant BunTest as Bun_test_runner
  participant ElectronMain as Electron_main_process
  participant Renderer as Electron_renderer
  participant Console

  Dev->>BunTest: run bun run test:e2e:fast
  BunTest->>BunTest: set RUN_E2E=1
  BunTest->>ElectronMain: launch packaged Electron app
  ElectronMain->>Renderer: load renderer URL
  Renderer-->>ElectronMain: did-finish-load
  ElectronMain->>ElectronMain: RUN_E2E == 1
  ElectronMain->>Console: log [e2e] renderer-ready
  ElectronMain->>Renderer: send init(uid, profileName)

  Renderer->>ElectronMain: console-message(level,message,line,sourceId)
  ElectronMain->>ElectronMain: if level >= error
  ElectronMain->>Console: log [e2e][renderer-error] sourceId:line message

  BunTest->>ElectronMain: wait for renderer-ready marker
  ElectronMain-->>BunTest: renderer-ready observed
  BunTest->>BunTest: assert readiness and no critical renderer-error logs
  BunTest-->>Dev: report fast-lane E2E result
```

Figure 1: Fast-lane E2E sequence from Bun invocation to readiness/error
assertions.

For screen readers: The following sequence diagram shows deep-lane execution
through Playwright CLI/Test, including interaction-path assertion and artefact
reporting.

```mermaid
sequenceDiagram
  actor Dev
  participant Bun as Bun_cli
  participant PWCLI as Playwright_CLI
  participant PWTest as Playwright_Test_runner
  participant ElectronMain as Electron_main_process
  participant Renderer as Electron_renderer
  participant Console as Console

  Dev->>Bun: run bun run test:e2e:deep
  Bun->>Bun: test:e2e:prepare (rimraf dist/tmp/root/test)
  Bun->>PWCLI: install chromium
  PWCLI-->>Bun: chromium installed

  Bun->>PWCLI: test -c playwright.e2e.config.ts
  PWCLI->>PWTest: run tests in test/e2e-deep

  PWTest->>ElectronMain: launch packaged Electron app
  ElectronMain->>Renderer: load renderer URL
  Renderer-->>ElectronMain: did-finish-load
  ElectronMain->>Console: log [e2e] renderer-ready
  ElectronMain->>Renderer: send init(uid, profileName)

  PWTest->>Renderer: type sentinel command into terminal
  Renderer-->>ElectronMain: console-message events
  ElectronMain->>Console: log high severity errors as [e2e][renderer-error]

  PWTest->>Renderer: wait for rendered output containing sentinel
  Renderer-->>PWTest: terminal output with sentinel
  PWTest->>PWTest: assert interaction path

  PWTest-->>PWCLI: report test result
  PWCLI-->>Dev: generate report and artefacts on failure
```

Figure 2: Deep-lane E2E sequence from Bun command orchestration to Playwright
interaction and reporting.

Before either lane, build packaged artefacts with `bun run dist` if they do not
already exist.

### Proofs

The dispatcher's contractual logic is one pure state machine,
`lib/command-dispatch/policy/invocation-machine.ts`, listed in
`LemmaScript-files.txt` alongside the other verified modules. `make prove`
verifies it with the rest.

The gate requires `bun install` for the pinned `node_modules/.bin/lsc`, Dafny
4.11.x, and Z3 4.12.1 where Dafny looks for its solver. `bin/prove.sh` checks
all three before it starts, and `prove` is part of `make all`.

The machine imports nothing, starts no timers, and reads no clock, which is
what keeps it a total function LemmaScript can translate. Its obligations are
annotated with `//@ verify` and `//@ requires` or `//@ ensures` comments, and
the trace-level lemmas live beside it in `invocation-machine.dfy`.

`make prove` checks the machine. The fast-check properties in
`test/unit/command-dispatch/` check that the asynchronous interpreter refines
it. Run both when changing either.

## Default test gate

`make test` runs the unit test suite. Run `make lint` separately for the Biome,
Oxlint, and package-boundary checks. The test target intentionally omits E2E
tests to keep the default loop fast.

### Sub-component extraction

When a renderer component grows beyond a single responsibility, extract
internal sub-components as module-private `const` declarations in the same
file. Only export the public-facing component. This keeps the module API
surface small while enabling focused unit tests through the parent's rendered
output.

Example: `lib/components/searchBox.tsx` defines `SearchResultsCount` and
`SearchNavigation` as internal constants and exports only `SearchBox`.

### Translation key conventions

Translation keys live in `lib/hooks/use-translation.ts`. Every key must have an
English default in `headerLabelDefaults`; partial locale dictionaries fall back
to the default for any missing key. When adding new labels:

1. Add the key and its English value to `headerLabelDefaults` in
   `lib/hooks/use-translation.ts`.
2. Add translations to each locale dictionary in `translationDictionaries` in
   `lib/hooks/use-translation.ts`.
3. Add the prop to the presentational component's prop type.
4. Wire the label into the logic hook (`useSearchBoxLabels`) and then into any
   wrapper that threads those hook-provided labels into the presentational
   component; mention `useTranslation` only as the historical exception where a
   wrapper still directly calls it.
5. Extend `test/unit/use-translation.test.ts` to assert the key in each
   supported locale.
6. Extend/verify the SearchBox DOM-wiring suite
   (`test/unit/search-box-css-modules.test.tsx`) to ensure the label is
   rendered and attached correctly in the SearchBox component.

### Preserving legacy plugin-targeted class names

When migrating styled-jsx blocks to CSS Modules, class names that external
plugins or user custom CSS may target must remain attached to the same
elements. Apply both the CSS Module token and the legacy string:

```tsx
<div className={`${styles.termFit} term_fit`}>
```

Document intentionally retired legacy class names in the migration ExecPlan
under `Decision log`.

### Label-threading with translation wrappers

Accessibility labels that vary by locale are threaded via a narrow prop
interface rather than read directly inside the presentational component. The
pattern has two layers:

1. **Presentational component** (`SearchBox`) accepts every label as an
   explicit typed prop. This makes labels testable in isolation and keeps the
   component independent of the translation mechanism.

2. **Translation logic hook** – encapsulate translation lookup in a dedicated
   logic hook (e.g., `useSearchBoxLabels`) that calls `useTranslation()` and
   returns the mapped labels. View components receive labels via props and
   remain pure:

   ```tsx
   const useSearchBoxLabels = () => {
     const t = useTranslation();
     return {
       searchLabel: t('search'),
       noResultsLabel: t('noResults'),
       matchCaseLabel: t('matchCase'),
       matchWholeWordLabel: t('matchWholeWord'),
       useRegexLabel: t('useRegex'),
       previousMatchLabel: t('previousMatch'),
       nextMatchLabel: t('nextMatch'),
       closeLabel: t('close')
     };
   };

   // Usage in a parent component
   type ParentComponentProps = Omit<
     SearchBoxProps,
     keyof ReturnType<typeof useSearchBoxLabels>
   >;
   const ParentComponent = (props: ParentComponentProps) => {
     const labels = useSearchBoxLabels();
     return <SearchBox {...props} {...labels} />;
   };
   ```

   **Exception:** `TranslatedSearchBox` in `lib/components/term.tsx` is a
   documented wrapper component that calls `useTranslation()` directly. This is
   an intentional exception to the hook-based pattern for historical
   compatibility; new code should prefer the `useSearchBoxLabels` approach.

## Settings tab practice

`SettingsView` uses `hasSeparateTabRow` to apply `settingsShifted` and move the
panel below a separate tab row. On macOS the tabs share the title row.

The settings tab is described in
[settings-tab-architecture.md](settings-tab-architecture.md), and the decisions
behind it are in
[ADR 010](adrs/adr-0010-settings-tab-hosting-and-persistence.md). Three rules
matter when changing it.

### One writer, one activation path

- The only code that may change the user's config file is
  `app/config/config-file-writer.ts`. Do not call `writeFile` on the config
  path anywhere else; route a new writer through the writer module.
- The only way to change the active tab is `activateTab(uid)` in
  `lib/actions/tab-strip.ts`. Do not dispatch `setActiveGroup` directly for a
  user-facing tab change; the settings slice relies on the strip's ordering.
- The renderer reads settings only through `SettingsGateway`. Do not import
  `ipcRenderer` in a settings component.

### Adding a core setting

1. Add the key to `CORE_SETTINGS_CATALOGUE` in
   `lib/settings/core-catalogue.ts` with its category and control. If it
   presents a key that is not already in `CoreSettingKey`, add it to
   `shared/src/settings/core-keys.ts` first. If it cannot be edited safely (a
   structured value, a union, free-form code), add it to `EXCLUDED_CONFIG_KEYS`
   with a reason instead. A parity test fails until every schema property is
   decided.
2. Add the label to `settingLabels` in `lib/settings/i18n/index.ts`. The table
   is typed `Record<CoreSettingKey, string>`, so a missing label is a compile
   error. Add a description if the setting needs one.
3. Add the write rule to `SETTINGS_WRITE_POLICY` in
   `app/settings/settings-write-policy.ts`. Bounds are write-time and UI-only;
   never add them to the load schema, which must keep accepting every file that
   loads today.
4. Run `make test`. The parity suite compares the catalogue, the controls, the
   schema types, the enum options, and the policy bounds.

### The active surface

While the settings tab is active, the command dispatcher's admission gate
disables every command outside the allow-list in
`lib/settings/surface-command-gate.ts`. `createSettingsSurfaceCatalogue`
(`lib/command-dispatch/adapters/settings-surface.ts`) reports
`defaultWhen: 'false'` for a gated command, so the keybinding binder refuses it
with `COMMAND_DISABLED` and leaves the key alone instead of calling
`preventDefault`; native editing therefore works in the fields.
`createSettingsSurfaceExecutor` closes the tab for `pane:close` and refuses a
gated command that reaches execution from a source the admission gate does not
cover. Both wrappers are wired in `lib/command-dispatch/compose.ts`, and
`lib/index.tsx` supplies the controller from the store. A new command that must
work there needs an entry in that allow-list; a test drives every command in
the three platform keymaps.

Terminals are never hidden with `display: none`. The terminal and settings
layers keep an explicit width and height, and the inactive layer is moved
offscreen by changing `left` only, because a size change would fire the
terminal's `ResizeObserver` and refit the PTY.

## Property tests and proofs practice

### `fast-check`

Property suites live in `test/unit/*.property.test.ts` and take their run count
from `test/testUtils/fast-check-runs.ts`:

```ts
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

fc.assert(property, {numRuns: fastCheckRunCount()});
```

`FAST_CHECK_NUM_RUNS` defaults to 200 in the shared gate and is raised to 1,000
for milestone acceptance runs. Prefer a relation over an example: round trips,
oracles, metamorphic composition, and model-based sequences. A suite that
asserts a classification (for example "at least 20 % of runs have a non-empty
result") must say why in a comment next to the assertion.

### LemmaScript and Dafny

Annotated sources carry `//@` comments and stay the shipped code. Each listed
file has two artefacts:

- `foo.dfy.gen` is generated; never edit it.
- `foo.dfy` is the proof: generated code plus handwritten lemmas, witnesses,
  and assertions. `lsc check` requires the difference to be additions only.

- Add every verified file to `LemmaScript-files.txt` (one path per line; the
  batch reader does not accept comments).
- `make proofs` is an alias for `make prove`, which runs `bin/prove.sh`:
  it regenerates through `bin/generate-dafny.mjs`, refuses a vacuous run, and
  verifies the list with `lsc check --backend=dafny`.
- `make proofs-fresh` regenerates each artefact through
  `bin/generate-dafny.mjs`, compares it with the committed copy, and restores
  the committed copy. It runs as part of `make lint`.
- `make prove` needs Dafny 4.11.x on `PATH`
  (`dotnet tool install --global dafny --version 4.11.0`) with Z3 4.12.1 beside
  the `dafny` executable or on `PATH`. `make proofs-fresh` is Dafny-free, so
  the ordinary lint gate does not need the verifier.
- `bin/prove.sh` rejects every Dafny trust construct except two exact
  declarations: `emptyUserKeymaps` and LemmaScript's `StringSplit` model of
  `String.prototype.split`. A proof that needs another axiom must extend that
  admitted list deliberately, with a stated justification.
- After editing an annotated `.ts`, run
  `bunx lsc regen --backend=dafny <file>` — never delete the `.dfy` and run
  `gen`, which discards every proof.
- `//@ assume` is never an acceptable fix for a failing obligation. Restructure
  the code, tighten a `requires`, or prove a helper lemma in the `.dfy`.
- Mark every helper used in a specification with `//@ verify` as well as
  `//@ pure`; once a file has one verified function, only marked functions are
  extracted.
- LemmaScript 0.6.12 is pinned exactly and patched locally
  (`patches/lemmascript@0.6.12.patch`) so generic record types and generic
  union lookups work. Keep the version pin when changing proofs.

### The Proofs workflow

`.github/workflows/proofs.yml` runs on a pull request only when a path it
covers changes: `shared/src/settings/**`, `app/config/keybindings-policy.ts`,
`test/proofs/**`, any `*.dfy` or `*.dfy.gen`, `LemmaScript-files.txt`, the
`Makefile`, `bin/prove.sh`, `bin/generate-dafny.mjs`,
`scripts/check-proof-freshness.mjs`, the LemmaScript patch, `package.json`,
`bun.lock`, or the workflow itself. It can also be dispatched by hand.

The job pins `DAFNY_VERSION: 4.11.0` and caches `~/.dotnet/tools` under that
version. On a cache miss it installs Dafny with `dotnet tool install`, then
downloads the Z3 4.12.1 release, checks its recorded SHA-256
(`c5360fd157b0f861ec8780ba3e51e2197e9486798dc93cd878df69a4b0c2b7c5`), and
installs the binary as `~/.dotnet/tools/z3/bin/z3` with a `z3-4.12.1` symlink,
because the NuGet tool ships no solver. The job then runs `make proofs` and
`make proofs-fresh`. It is advisory while the suite settles, as recorded in ADR
009; treat a red run as a real failure and not as a flake.

### A compiled-output hazard

`tsgo` emits a parenthesized `return` whose first line is a comment as `return`
with the expression on the next line. Automatic semicolon insertion then makes
the function return `undefined` and the expression dead code. Unit tests run
the TypeScript source and cannot see this; a packaged build can.

```ts
// Avoid: the emitted JavaScript returns undefined.
return (
  // comment
  expression
);

// Prefer: assign first, then return.
const value = expression;
return value;
```

This is why the deep E2E lane runs the packaged app: it is the only gate that
executes the emitted JavaScript.

## Reordering terminal tabs

The vertical tab rail calls `reorderRootTab(sourceUid, targetUid, position)`
for both pointer drops and keyboard moves. The host handles
`TERM_GROUP_REORDER` by moving the source immediately before or after the
target in the root order. Pass stable root identifiers. Missing roots, nested
panes and moves relative to the same tab leave the order unchanged. Settings
stays outside the terminal order.

Reordering preserves the active session, split trees and mounted terminals.
Cancelling a drag or removing its source or target must leave the remaining
tabs in their existing order.
