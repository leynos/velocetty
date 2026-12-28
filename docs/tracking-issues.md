# Tracking issues

## BIOME-001 Re-enable Biome legacy rules

Status: Open  
Owner: TBD  
Last updated: 2026-01-28  
Issue: [#24](https://github.com/leynos/velocetty/issues/24)

### BIOME-001 summary

- Re-enable Biome rules currently disabled for legacy code:
  `noExplicitAny`, `noNonNullAssertion`, `useNodejsImportProtocol`,
  `useExhaustiveDependencies`, and the accessibility (a11y) rule set.
- Record each rule's enablement date in
  `docs/velocetty-hyper-codebase.md`.

### BIOME-001 exit criteria

- All targeted rules are enabled with no new lint violations.
- Roadmap item 1.4.8 is complete.

## BOUNDARY-001 Parse CommonJS imports in package boundary checks

Status: Open  
Owner: TBD  
Last updated: 2026-02-12  
Issue: [#23](https://github.com/leynos/velocetty/issues/23)

### BOUNDARY-001 summary

- Extend `scripts/check-package-boundaries.mjs` to detect boundary violations in
  CommonJS `require(...)` usage as well as ECMAScript modules (ESM) `import`/
  `export` forms.
- Prefer Abstract Syntax Tree (AST)-based parsing over regex-only
  matching so alias, relative, dynamic, and CommonJS import forms are evaluated
  consistently.
- Add targeted unit tests for the checker to prevent regressions in import
  detection logic.

### BOUNDARY-001 exit criteria

- `bun run check:boundaries` fails on disallowed cross-layer imports using
  `require(...)`.
- Checker tests cover alias, relative, dynamic import, and CommonJS paths.
- `make lint` and `make test` remain green with the stronger guardrail.

## CONTRACT-001 Decouple schema generation from legacy typings source

Status: Open  
Owner: TBD  
Last updated: 2026-02-12  
Issue: [#22](https://github.com/leynos/velocetty/issues/22)

### CONTRACT-001 summary

- Move the schema generation source of truth to `shared/src/types/config.ts`
  and remove reliance on `typings/config.d.ts` as generator input.
- Keep `typings/` exports as compatibility shims only during migration.
- Preserve runtime compatibility by continuing to sync generated schema output
  to `app/config/schema.json` until downstream runtime consumers are migrated.

### CONTRACT-001 exit criteria

- `bun run generate-schema` reads source types from `shared/` directly.
- `typings/config.d.ts` is no longer part of schema generation inputs.
- Generated schema remains identical for runtime consumers and all gates pass.

## CONFIG-001 Support hot-reload for WebGL renderer setting

Status: Open  
Owner: TBD  
Last updated: 2026-03-27

### CONFIG-001 summary

- Remove the current requirement to restart terminal sessions after changing
  `webGLRenderer`.
- Apply renderer-setting changes to existing sessions without reopening tabs.
- Preserve fallback behaviour when WebGL contexts are unavailable.
- The reloadability registry in `shared/src/constants/config-reloadability.ts`
  currently classifies `webGLRenderer` as `restart`-required pending this work.

### CONFIG-001 exit criteria

- Changing `webGLRenderer` takes effect for active sessions without restart.
- Update `webGLRenderer` classification to `live` in the reloadability registry.
- Unit or integration tests cover hot-reload behaviour and fallback handling.
- `make lint` and `make test` remain green.

## CONFIG-002 Support workspace-level configuration overrides

Status: Open  
Owner: TBD  
Last updated: 2026-03-27

### CONFIG-002 summary

- Implement workspace-level configuration overrides (e.g.,
  `.velocetty/config.json5` in a project root).
- Extend the layering system to support: defaults → user → workspace → runtime.
- Define workspace discovery and resolution rules.
- Coordinate with reloadability semantics when workspace settings change.

### CONFIG-002 background

Deferred from roadmap item `3.1.2`. The layering infrastructure in
`app/config/layering.ts` supports workspace layers, but the workspace discovery
and resolution paths are not yet defined.

### CONFIG-002 exit criteria

- Workspace config files are discovered and loaded.
- Layering order is: defaults → user → workspace → runtime.
- Changes to workspace settings trigger appropriate reload/restart warnings.
- Documentation updated in `docs/developers-guide.md`.
- `make lint` and `make test` remain green.

## CONFIG-003 Align application and CLI configuration-tree inputs

Status: Open  
Owner: TBD  
Last updated: 2026-10-30

### CONFIG-003 summary

- The configuration-tree rules are shared between the application
  (`app/config/config-tree.ts`) and the CLI
  (`shared/src/config/config-tree.ts`), and a parity test covers the pure
  function. The inputs they are given still differ.
- The CLI derives the legacy Hyper tree as `<appData>/Hyper` by string join,
  whereas the application passes Electron's `userData` path.
- The CLI compares candidate trees with string equality, because its narrow
  filesystem slice cannot call `realpath`. The application can, so a symlinked
  dotfiles configuration can resolve differently.
- The CLI treats any `NODE_ENV` other than `production` as development mode,
  whereas the application uses `electron-is-dev`.
- The CLI's filesystem probe is now four-state like the application's, so a
  dangling symlink counts as present and a permission or I/O fault counts as
  `inaccessible` in both. Each side builds the probe with its own copy of
  `createPathProbe`, because they cannot share a concrete filesystem module,
  and KB-PATH-3 compares the two classifications.
- Recorded as a known risk in
  [ADR 008](adrs/adr-0008-velocetty-configuration-directory.md).

### CONFIG-003 exit criteria

- The CLI receives `realpath`-capable comparison, or both sides document why
  string equality is sufficient.
- ~~Broken-link handling is either shared or explicitly documented as an
  application-only guarantee.~~ Both probes are four-state, classify a
  permission fault the same way, and are compared by KB-PATH-3; only the
  concrete filesystem access differs.
- Development-mode detection has a single definition used by both sides.
- Tests cover a symlinked tree and a dangling symlink on both sides.

## CONFIG-004 Rename the Electron `userData` directory away from `Hyper`

Status: Open  
Owner: TBD  
Last updated: 2026-10-30

### CONFIG-004 summary

- Velocetty now reads and writes configuration under a Velocetty-named tree, but
  `app/package.json` still sets `"productName": "Hyper"`, so Electron and
  `electron-store` continue to use `<appData>/Hyper` as `userData`.
- That directory holds application state, not configuration: window layout,
  `Preferences`, caches, and the `config.json` that `electron-store` writes.
  Roadmap item `3.2.1` deliberately left it alone.
- On Linux the Hyper tree and `userData` are the same directory, so the two
  concepts are easy to confuse in support discussions.
- Changing `productName` renames the directory and would strand existing
  application state unless a migration is written.

### CONFIG-004 exit criteria

- `productName` names Velocetty, and `userData` resolves to a Velocetty-named
  directory on every platform.
- A one-time migration moves or imports existing application state without
  losing window layout or preferences.
- The users' guide and
  [ADR 008](adrs/adr-0008-velocetty-configuration-directory.md) are updated.

## CSSCOMPAT-002 Remove the inert `termCSS` key

Status: Open

Owner: @leynos

Last updated: 2026-12-26

Review by: 2027-03-26 or the next configuration-schema change

Issue: [#291](https://github.com/leynos/velocetty/issues/291)

### CSSCOMPAT-002 summary

- `termCSS` is accepted by the schema but has no rendering effect. A non-empty
  value now produces a configuration warning directing users to `css`.
- Mitigation: keep the key accepted for now, warn once while it remains
  non-empty, and document the working `css` setting in the users' guide.

### CSSCOMPAT-002 exit criteria

- Remove `termCSS` in the next configuration-schema change from the schema,
  defaults, types, reducer, IPC schema, and both reloadability registries.
- Confirm existing files with the old key remain readable as unknown keys.

## KEYMAP-001 Align plugin keybinding precedence with the design

Status: Open  
Owner: TBD  
Last updated: 2026-10-30

### KEYMAP-001 summary

- The design orders keybinding precedence as user bindings, then
  plugin-contributed defaults, then core defaults (`docs/velocetty-design.md`,
  §Resolution and precedence).
- The implementation differs in two ways. `mergeRuntimePluginKeybindings`
  spreads runtime plugin keybindings first and the resolved keymaps second
  (`app/runtime/plugin-runtime.ts`), so core defaults beat plugin defaults.
  Legacy `decorateKeymaps` hooks then run after user overrides
  (`app/plugins.ts`), so a plugin can change or remove a user's binding.
- [ADR 007](adrs/adr-0007-keybindings-json5-storage.md) records this as a known
  limitation. Roadmap item `4.2.1` owns the full precedence rules.
- Users are told about the `decorateKeymaps` effect in the
  [users' guide](users-guide.md).

### KEYMAP-001 exit criteria

- Plugin defaults outrank core defaults, and user bindings outrank both.
- `when`-scoped resolution and conflict detection follow the design.
- An end-to-end or integration test pins the precedence order.
- The limitation is removed from ADR 007 and the users' guide.

## KEYMAP-002 Classify the `keymaps` key for reloadability

Status: Open  
Owner: TBD  
Last updated: 2026-10-30

### KEYMAP-002 summary

- `getKeyScope` in `app/config/reloadability-registry.ts` and in
  `shared/src/constants/config-reloadability.ts` recognizes a keymap key through
  `KEYMAP_KEYS = new Set(['keymap'])`.
- The configuration key is `keymaps`, plural. A `keymaps` change in
  `config.json5` is therefore classified as `profile` scope rather than
  `keymap` scope, and falls back to the fail-safe `restart` classification.
- Today keybindings live in `keybindings.json5`, which has its own watcher and
  reload path, so the mismatch has no user-visible effect. It would matter to
  the legacy `keymaps` key and to any future consumer of the scope helper.
- Both copies are mirrored, so a fix must change both and keep the parity test
  green.

### KEYMAP-002 exit criteria

- The keymap key set matches the configuration key, in both copies.
- A unit test asserts the scope of `keymaps` and of an unknown profile key.
- `docs/developers-guide.md` describes the scope helper without the mismatch.

## KEYMAP-003 Split the importer and keybindings service from their adapters

Status: Resolved (2026-11-01)  
Owner: @leynos  
Last updated: 2026-11-02

### KEYMAP-003 summary

- `getDefaultConfig` is named as a query, but its uncached path calls
  `load('startup')` (`app/config/import-sources.ts:409-412`). That command
  creates the plugin directories, copies both JSON schemas, and bootstraps
  `config.json5` when it is missing. The behaviour is inherited: the equivalent
  side effects are documented on `origin/main` at
  `app/config/import.ts:353-362` and performed by its `_importConf` helper.
- This branch adds the `keybindings.schema.json` copy to `ensureSchemaFile`,
  so a query made before start-up copies one more file than before. It does not
  seed `keybindings.json5`: `getDefaultConfig` never starts the keybindings
  service, which a test pins by asserting the importer's init hook and the
  notification sink stay untouched.
- `createConfigSourceLoader` imports `fs-extra` directly, reads `process.env`
  for the debug flag, and writes to `console`, while
  `ConfigSourceLoaderDependencies` injects only `notify` and `warn`
  (`app/config/import-sources.ts:69-73`, `:7`, `:155`, `:165`, `:236`, `:247`,
  `:264`, `:286`).
- `app/config/keybindings.ts` owns the accepted-state policy but imports the
  JSON5 codec, passes the store's filesystem `location` into parse diagnostics,
  serializes the seed, calls `removeStaleTemporaryFiles`, and emits
  notifications and console warnings. `app/config/keybindings-store.ts` imports
  its port types back from the service, so the adapter depends on the module it
  implements.
- The change was structural: it moved boundaries across the importer, the
  service, the store, the composition root, and their test fakes. No
  correctness, safety, or data-loss defect followed from the shape it recorded,
  and the storage behaviour this branch delivers is preserved by the split —
  the store, symlink, mode, retry, and stale-file tests all still pass.

### KEYMAP-003 resolution

The split landed on 2026-11-01. Each exit criterion now has a delivered
counterpart:

- `getDefaultConfig` is a pure query. It returns a structured result — a
  defensive copy of the cached bundled defaults, the fallback cause when the
  bundled file was unusable, and whether the platform keymap could be read —
  and performs no directory, schema, or user-file write and sends no
  notification. A separate `load('startup')` command owns every start-up side
  effect, including announcing a bundled-defaults or platform-keymap fault once.
- `createConfigSourceLoader` takes `fs`, `isDebugEnabled`, `warn`, and `error`
  as optional ports with production defaults, so a test can substitute each one
  and assert on what the loader actually calls.
- `app/config/keybindings-ports.ts` holds `KeybindingsStore`,
  `KeybindingsTextCodec`, the read and write outcomes, the bounded storage
  failure vocabulary, and the notice and reporter types. The service receives
  the codec as a port, so it never imports the JSON5 implementation.
- `app/config/keybindings-store.ts` is the only module that names a filesystem
  path or an errno; `app/config/keybindings-notifier.ts` owns the presentation
  strings; `app/config.ts` owns stale-temporary-file cleanup and wires rename
  retries into the recorder.
- `test/testUtils/memory-keybindings-store.ts` drives the service with a
  domain-shaped fake, and `test/testUtils/keybindings-store-harness.ts` drives
  the adapter through an injected filesystem, including injected write faults.

### KEYMAP-003 exit criteria

- [x] `getDefaultConfig` performs no writes and sends no notifications.
- [x] The importer receives injected filesystem, environment, and logging
  ports.
- [x] The store port and domain outcome types live in a neutral module, with
  codec parse and seed serialization injected as ports.
- [x] Filesystem paths, console writes, notifications, retry reporting, and
  stale temporary-file cleanup live in the adapter or the composition root.
- [x] Unit tests exercise the service against domain-shaped fakes and the
  adapter against a fake filesystem.

## KEYMAP-004 Make the start-up bootstrap create atomic

Status: Open  
Owner: @leynos  
Last updated: 2026-11-12  
Issue: [#270](https://github.com/leynos/velocetty/issues/270)

### KEYMAP-004 summary

- Start-up decides whether it may create `keybindings.json5` from an
  observation taken earlier, then writes the content through a temporary
  sibling and a rename. The rename replaces any file that appeared in between
  rather than keeping it.
- The policy model proves the decision, not the write: KB-POL-2 in
  `app/config/keybindings-policy.dfy` states that a seed follows an observation
  of a missing file, and says nothing about the state of the directory when the
  rename runs.
- Single-process behaviour is covered by the bootstrap tests. The
  cross-process race is deferred, and the ADR, the configuration architecture
  note, the developer guide, and the pull request describe the decision rather
  than claiming the write itself is create-if-absent.

### KEYMAP-004 exit criteria

- The bootstrap either leaves a file another process created intact or reports
  a bounded failure, through an atomic create-if-absent primitive.
- A regression creates the file between the observation and the write and
  asserts that its content survives.

## WINARM64-001 Track Windows aarch64 CI enablement after Bun support lands

Status: Open  
Owner: @leynos  
Last updated: 2026-02-25  
Issue: [#35](https://github.com/leynos/velocetty/issues/35)

### WINARM64-001 summary

- Roadmap item `1.4.15` currently uses the blocker path for Windows aarch64
  because Bun does not publish a Windows arm64 runtime artefact.
- Evidence captured on 2026-02-25 from the latest Bun release
  (`bun-v1.3.9`, published 2026-02-08): assets include `bun-windows-x64*` and
  no Windows arm64 asset.
- Mitigation: keep Windows x64 CI as the required host-platform lane and
  re-evaluate Windows aarch64 lane enablement on each Bun release.

### WINARM64-001 exit criteria

- Latest Bun release publishes a Windows arm64 asset suitable for
  `oven-sh/setup-bun` installation.
- A Windows aarch64 CI lane is enabled and green for install, build, lint, and
  test gates, or a replacement upstream-supported installation path is
  documented.
- `docs/developers-guide.md` and roadmap item `1.4.15` are updated to reflect
  the unblocked state.

## CSSCOMPAT-001 Retired Hyper selectors

- Status: Open
- Owner: @leynos
- Review by: 2027-03-26 or roadmap 6.1.1, whichever comes first
- Issue: [#290](https://github.com/leynos/velocetty/issues/290)

Mitigation: warn users and plug-in authors about retired names and document the
supported surface. At review, decide which groups need additional stable hooks
using reported breakages. New entries must specify a date and an event trigger.

## CSP-001 Restrict renderer styles

- Status: Open
- Owner: @leynos
- Review by: 2027-03-26 or a window preference or plugin runtime change
- Issue: [#436](https://github.com/leynos/velocetty/issues/436)

The 28 December 2026 review of #441 at `7b1eba19` found that split panes still
set dimensions and border colours at runtime. The sandbox restricts script
execution, but leaves custom CSS and terminal styles in use. Keep #436 open.
Mitigation: move application styles to external and constructed stylesheets,
resolve XTERM-001 and check plugin compatibility before enforcing `style-src`
with an Electron regression test.

## CSP-002 Scope the application origin

- Status: Open
- Owner: @leynos
- Review by: 2027-03-26 or the remote frontend work
- Issue: [#437](https://github.com/leynos/velocetty/issues/437)

Mitigation: the file origin permits local scripts. Keep object, base and form
restrictions while migrating to a scoped application protocol. Verify that the
renderer can load approved decorators without granting arbitrary files the
application origin.

## XTERM-001 Qualify DOM renderer styles

- Status: Open
- Owner: @leynos
- Review by: 2027-03-26 or Phase 2 rendering work
- Issue: [#438](https://github.com/leynos/velocetty/issues/438)

Mitigation: use WebGL on the normal path. Track scoped packages in #317. Check
injected style elements and attribute writes on the required DOM fallback
before tightening the policy. A package rename alone cannot close this item.

## PLUGINCOMPAT-001 Migrate inline plugin code

- Status: Open
- Owner: @leynos
- Review by: 2027-03-26 or the plugin runtime redesign
- Issue: [#439](https://github.com/leynos/velocetty/issues/439)

The 28 December 2026 review of #441 at `7b1eba19` confirmed that an external
renderer module decorated a visible tab and received window events through the
restricted bridge in both Electron start-up cases. The
[script migration guide](migration-renderer-csp.md) covers inline scripts,
event attributes and JavaScript URLs.

Mitigation: keep #439 open until the sandbox and script policy land together.
Record any compatibility reports there.

## Post-removal hardening review

The [review milestone](https://github.com/leynos/velocetty/milestone/1) groups
these entries with #289 through #293. Use the earlier of each date and trigger.
The sandboxed image probe for #292 failed with zero storage under the original
script policy. The same probe passed with WebAssembly compilation permitted in
[#435](https://github.com/leynos/velocetty/pull/435). The earlier result in the
Node-enabled renderer does not apply to the sandbox. The approved D-8 decision
therefore takes the WebAssembly branch. JavaScript string evaluation remains
prohibited. No separate CSP-003 deferral is needed.
