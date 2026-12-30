# Roadmap: Velocetty implementation

This roadmap translates the product requirements and technical design into
phased, measurable delivery tasks. It is intentionally implementation-focused
and uses the command system, JSON5 configuration, and plugin model as the
backbone for all subsequent work.

Scope notes:

- This roadmap is a planning tool, not a schedule; it contains no timeframes.
- Tasks are sized to be deliverable in weeks, not quarters.
- Dependencies are called out explicitly using dotted notation.
- Each task references the design or PRD section it implements.

## Out of scope for this roadmap

- Marketplace, payments, or plugin monetization flows.
- Multi-user collaboration or shared terminal sessions.
- Persisting full terminal scrollback across restarts.

## 1. Core scaffolding and shared contracts

### 1.1. Repository split and build foundations

- [x] 1.1.1. Establish `frontend/`, `backend/`, and `shared/` package
  boundaries. See [velocetty-design.md](velocetty-design.md) §Repository layout
  and module boundaries.
  - [x] Define TypeScript path aliases and build outputs for each package.
  - [x] Move shared types, schemas, and constants into `shared/`.
  - [x] Success criteria: each package builds in isolation; cross-package
    imports are one-directional (`frontend` → `shared`, `backend` → `shared`).
- [x] 1.1.2. Introduce a transport abstraction with an Electron IPC adapter.
  See [velocetty-design.md](velocetty-design.md) §Host migration: Electron to
  Tauri.
  - [x] Define a transport interface for command invocation and event streams.
  - [x] Implement Electron IPC adapter using existing RPC wiring.
  - [x] Success criteria: command invocation works end-to-end via the adapter
    without direct Electron calls inside the command layer.
  - [x] Outstanding concerns (deferred follow-ups):
    - [x] Remove remaining `window.rpc`-based UI event subscriptions in
      renderer surfaces (`lib/containers/hyper.tsx`,
      `lib/components/term.tsx`) and migrate them behind transport
      abstractions once a host-agnostic facade is agreed. See
      [velocetty-design.md](velocetty-design.md) §Host migration:
      Electron to Tauri.
    - [x] Replace direct `lib/transport/electron-ipc-transport.ts`
      imports with a barrel module (`lib/transport/index.ts`) so the
      host backend can be swapped at a single composition boundary. See
      [velocetty-design.md](velocetty-design.md) §Host migration:
      Electron to Tauri.
    - [x] Add end-to-end bootstrap regression coverage for
      high-frequency streams and continue using transport-path
      assertions beyond this milestone. See
      [velocetty-design.md](velocetty-design.md) §Testing.

### 1.2. Command primitives and context key engine

- [x] 1.2.1. Implement shared command definition types and registry APIs. See
  [velocetty-design.md](velocetty-design.md) §Command system design.
  - [x] Define `CommandDefinition`, metadata, and optional arg/result schemas.
  - [x] Implement registry CRUD with deterministic ordering.
  - [x] Success criteria: registry can enumerate commands, and arg schema
    validation returns structured errors for invalid input.
- [x] 1.2.2. Implement the context key service and `when` parser/evaluator. See
  [velocetty-design.md](velocetty-design.md) §Context keys and “when”
  expressions.
  - [x] Implement AST parsing for logical operators, comparisons, and grouping.
  - [x] Provide evaluation against a key/value map with explicit types.
  - [x] Success criteria: unit tests cover all operators and precedence, and
    evaluation is deterministic across runs.

### 1.3. Golden path example plugin

- [x] 1.3.1. Ship a golden path plugin demonstrating commands, settings, and
  tab decorations. See [velocetty-design.md](velocetty-design.md) §Plugin
  runtime and §Tab decoration API; see
  [PRD](velocetty-product-requirements-document.md) §Workstreams and
  deliverables.
  - [x] Plugin manifest created with settings schema and sensible defaults.
  - [x] Command and keybinding registered and working in the plugin runtime.
  - [x] Tab decoration provider registered producing deterministic decorations.
  - [x] Success criteria: plugin can be enabled/disabled, settings persist to
    JSON5, and decoration updates are event-driven.
  - [x] Integrator gate: passed on the integration branch — `bun install`,
    `make build`, `make check-fmt`, `make lint`, and `make test` all
    succeeded.

### 1.4. Quality gates and supply-chain hygiene

- [x] 1.4.1. Lint succeeds with recommended settings enabled.
- [x] 1.4.2. `bun audit` reports no critical, high, or medium vulnerabilities.
- [ ] 1.4.3. Continuous Integration (CI) dependencies are pinned to SHAs.
- [x] 1.4.4. Fully remove dependencies on Yarn and AVA, including in CI.
- [ ] 1.4.5. Replace Husky with `git-hooks` for repository hook management.
- [x] 1.4.6. Adopt `tsgo` for TypeScript compilation and type checking.
- [x] 1.4.7. Publish the migration plan for replacing Webpack/Babel with
  esbuild (see ADR-002 and
  `docs/execplans/replace-webpack-babel-with-esbuild.md`).
- [ ] 1.4.8. Re-enable Biome rules currently disabled for legacy code:
  `noExplicitAny`, `noNonNullAssertion`, `useNodejsImportProtocol`,
  `useExhaustiveDependencies`, and the accessibility (a11y) rule set. Track
  each rule's enablement date in `docs/velocetty-hyper-codebase.md`. Tracking
  issue: BIOME-001 in `docs/tracking-issues.md`.
- [x] 1.4.9. Migrate to React 18.3 (see adr-003)
- [x] 1.4.10. Migrate to React 19.x (see adr-003)
- [x] 1.4.11. Migrate to Electron 28 (see adr-004)
- [x] 1.4.12. Migrate to Electron 34 (see adr-004)
- [x] 1.4.13. Migrate to Electron 40 (see adr-004). See
  [velocetty-design.md](velocetty-design.md) §Host migration: Electron to Tauri
  and [adrs/adr-0004-update-electron-40.md](adrs/adr-0004-update-electron-40.md)
  §Phase 3: Electron 40 validation.
  - [x] Align runtime anchors (`electron`, `electron-mksnapshot`,
    `@types/node`, rebuild target, and CI Node baseline).
  - [x] Success criteria: `bun install`, `make build`, `make check-fmt`,
    `make lint`, and `make test` pass.
- [x] 1.4.14. Execute the Webpack/Babel-to-esbuild migration plan from
  ADR-002 and remove legacy bundler dependencies from scripts and manifests.
  - [x] Switch default bundling scripts (`dev`, `build`, `build:hyper-app`) to
    the esbuild build entrypoint.
  - [x] Add migration contract tests for translation outcomes, packaging
    outcomes, and bespoke plugin validation.
  - [x] Rewrite snapshot bootstrap loading to remove Webpack-specific globals.
  - [x] Success criteria: `bun install`, `make build`, `make check-fmt`,
    `make lint`, and `make test` pass after cut-over.
- [x] 1.4.15. Restore cross-architecture CI reliability for host platforms.
  See [adrs/adr-0004-update-electron-40.md](adrs/adr-0004-update-electron-40.md)
  §Phase 3: Electron 40 validation and
  [developers-guide.md](developers-guide.md) §Electron runtime alignment.
  - [x] Retire armv7 CI lanes and release artefact targets, and replace required
    Linux ARM coverage with Linux aarch64.
  - [x] Resolve Linux aarch64 CI failures across install, build, lint, and test
    gates.
  - [x] Resolve macOS aarch64 CI failures across install, build, lint, and test
    gates.
  - [x] Stabilize Windows CI on x64 and add a Windows aarch64 lane if runner and
    toolchain support is available.
  - [x] If Windows aarch64 cannot be enabled, document the blocker and create a
    tracked follow-up item with explicit ownership. Tracking issue:
    `WINARM64-001` in `docs/tracking-issues.md`.
    Upstream blocker:
    [oven-sh/bun#9824](https://github.com/oven-sh/bun/issues/9824) (Bun on
    Windows aarch64).
  - [x] Success criteria: CI lanes are green for macOS aarch64, Linux aarch64,
    and Windows x64; armv7 lanes are removed; Windows aarch64 is either running
    in CI or explicitly tracked as blocked with a documented mitigation path.
- [x] 1.4.16. Publish the styled-jsx-to-CSS-Modules migration approach and
  inventory for Babel removal. Requires 1.4.14. See
  [adrs/adr-0002-replace-webpack-babel-with-esbuild.md](adrs/adr-0002-replace-webpack-babel-with-esbuild.md)
  §Required plugin and bespoke-transform analysis, and
  [1-4-16-styled-jsx-to-css-modules-migration-approach-and-inventory.md](execplans/1-4-16-styled-jsx-to-css-modules-migration-approach-and-inventory.md).
  - [x] Document all `styled-jsx` callsites and classify by migration pattern
    (local static, local dynamic, and global selectors).
  - [x] Define the target renderer styling model (CSS Modules for local scope,
    explicit global path for app-wide selectors, and custom-property policy for
    dynamic values).
  - [x] Success criteria: migration approach document is published with worked
    examples tied to repository files and an explicit decommission checklist.
- [x] 1.4.17. Migrate renderer style blocks from styled-jsx to CSS Modules.
  Requires 1.4.16. See [velocetty-design.md](velocetty-design.md) §Renderer
  process and
  [1-4-16-migrate-styled-jsx-to-css-modules-and-remove-babel.md](execplans/1-4-16-migrate-styled-jsx-to-css-modules-and-remove-babel.md).
  - [x] Add esbuild CSS Modules support (`.module.css` using `local-css`) and
    TypeScript module declarations for CSS imports.
  - [x] Migrate `lib/components/**` and `lib/containers/hyper.tsx` away from
    `<style jsx>` and `<style jsx global>` with parity-focused tests.
  - [x] Success criteria: no renderer source files contain `<style jsx` and
    style behaviour remains stable in unit and end-to-end checks.
- [x] 1.4.18. Remove styled-jsx bridge tooling and bridge-only Babel
  dependencies after migration parity is complete. Requires 1.4.17. See
  [adrs/adr-0002-replace-webpack-babel-with-esbuild.md](adrs/adr-0002-replace-webpack-babel-with-esbuild.md)
  §Validation gaps and required testing coverage.
  - [x] Remove bridge integration from `build/esbuild/run-esbuild.ts` and
    remove bridge implementation files/constants.
  - [x] Remove `typings/styled-jsx.d.ts` and update migration contract tests to
    validate CSS Modules outputs instead of `styled-jsx/style` transforms.
  - [x] Remove bridge-only Babel and styled-jsx dependencies from manifests and
    lockfile once build/test gates are green.
  - [x] Success criteria: `bun install`, `make build`, `make check-fmt`,
    `make lint`, and `make test` pass with no direct styled-jsx bridge path.
- [ ] 1.4.19. Close post-removal hardening tasks for security and compatibility.
  Requires 1.4.18 and 9.2.4.
  - [ ] Reassess Content Security Policy (CSP) constraints that were tied to
    inline style transform behaviour and document any remaining blocker.
  - [ ] Confirm plugin/custom CSS compatibility expectations and open tracking
    issues for any intentional breakage with ownership and mitigation.
  - [ ] Success criteria: follow-up constraints are either resolved or tracked
    with explicit owners and review dates.

## 2. Rendering overhaul

### 2.1. Visible-only rendering and WebGL context pool

- [x] 2.1.1. Implement pane visibility detection and a WebGL context pool. See
  [velocetty-design.md](velocetty-design.md) §Rendering: WebGL only for visible
  panes.
  - [x] Define a visibility model based on active tab, layout bounds, and
    occlusion.
  - [x] Allocate WebGL contexts only to visible panes with LRU eviction.
  - [x] Success criteria: hidden panes use Canvas, and WebGL usage never exceeds
    the configured maximum.
- [x] 2.1.2. Add context-loss recovery and fallbacks. See
  [velocetty-design.md](velocetty-design.md) §WebGL context pool.
  - [x] Detect context loss and immediately detach WebGL addons.
  - [x] Retry allocation when resources are freed.
  - [x] Success criteria: context loss does not crash the renderer and is
    observable via instrumentation.

### 2.2. Rendering instrumentation and performance baselines

- [x] 2.2.1. Add WebGL allocation and fallback metrics. See
  [velocetty-design.md](velocetty-design.md) §Observability.
  - [x] Record current and peak context counts.
  - [x] Record fallback events and reasons.
  - [x] Success criteria: metrics are visible in a developer diagnostics view or
    log output.
- [x] 2.2.2. Add PTY output batching and frame timing metrics. See
  [velocetty-design.md](velocetty-design.md) §Render scheduling and
  §Observability.
  - [x] Add a synthetic-load benchmark command and evidence-path contract:
    `bun run benchmark:pty-frame-timing` writes
    `/tmp/benchmark-<project>-<branch>-pty-frame-timing-synthetic-load.json`
    by default.
  - [x] Track input latency and long-frame counts.
  - [x] Confirm batching thresholds mirror existing semantics.
  - [x] Success criteria: benchmarks demonstrate stable frame times under
    synthetic load.

## 3. Configuration system: JSON5 and layering

### 3.1. JSON5 config loader and schema diagnostics

- [x] 3.1.1. Implement JSON5 parsing with schema validation. See
  [velocetty-design.md](velocetty-design.md) §Configuration system: JSON5 and
  layering.
  - [x] Parse `config.json5` and surface structured validation errors.
  - [x] Provide defaults and schema-derived documentation strings.
  - [x] Success criteria: invalid config reports path, message, and suggested
    fix.
- [x] 3.1.2. Define layering rules and hot-reload semantics. See
  [velocetty-design.md](velocetty-design.md) §Layering rules.
  - [x] Implement defaults → user config → runtime overrides.
  - [x] Specify which changes require restart vs live reload.
  - [x] Success criteria: live-reloadable settings apply without UI restart,
    and non-reloadable settings display clear warnings.

### 3.2. Keybindings and plugin settings storage

- [x] 3.2.1. Store keybindings in `keybindings.json5`. See
  [velocetty-design.md](velocetty-design.md) §Configuration system: JSON5 and
  layering.
  - [x] Provide read/write utilities with schema validation.
  - [x] Provide export/import utilities in the storage format (user-facing
    entry points: 4.2.2, 5.1.2).
  - [x] Success criteria: keybinding edits persist and hot-reload cleanly.
- [ ] 3.2.2. Persist plugin settings under namespaced keys. See
  [velocetty-design.md](velocetty-design.md) §Plugin settings persistence.
  - [ ] Define namespace conventions per plugin ID.
  - [ ] Ensure default values are applied when missing.
  - [ ] Success criteria: plugin settings survive restart and remain isolated
    per plugin.

## 4. Command system, keybindings, and palette

### 4.1. Command dispatcher and execution paths

- [x] 4.1.1. Implement the command dispatcher in the frontend. Requires 1.2.1.
  See [velocetty-design.md](velocetty-design.md) §Command registry and
  dispatcher, and
  [command-dispatch-architecture.md](command-dispatch-architecture.md).
  - [x] Validate arguments against schemas before invocation.
  - [x] Support cancellation via `AbortSignal`.
  - [x] Success criteria: commands invoked from UI, keybindings, and plugins all
    follow the same path.
- [ ] 4.1.2. Implement backend command registry and permission checks. Requires
  1.1.2 and 1.2.1. See [velocetty-design.md](velocetty-design.md) §Command
  registry and dispatcher.
  - [ ] Validate args again server-side for backend registry commands. The
    [renderer bridge](renderer-bridge.md) already validates its named IPC
    operations in main. The registry still needs to validate arguments for
    commands dispatched by ID, as scoped in the
    [frontend dispatcher
    plan](execplans/4-1-1-implement-frontend-command-dispatcher.md).
  - IPC tracing remains deferred until a command correlation contract can
    distinguish validation time from existing operation spans. The restricted
    bridge counts rejected requests by channel and category without recording
    arguments. See [ADR 015](adrs/adr-0015-restricted-renderer-bridge.md).
  - [ ] Return structured errors with codes and messages.
  - [ ] Success criteria: privileged commands are rejected without proper
    capability, and errors are surfaced in the UI.

### 4.2. Keybinding engine and editor UI

- [ ] 4.2.1. Implement keybinding parsing and resolution. Requires 1.2.2 and
  3.2.1. See [velocetty-design.md](velocetty-design.md) §Keybinding system
  design.
  - [ ] Support chords and platform-specific modifier mapping.
  - [ ] Implement deterministic precedence and conflict detection.
  - [ ] Success criteria: conflicts are surfaced with clear resolution hints.
- [ ] 4.2.2. Build the keybinding editor UI. Requires 4.2.1. See
  [velocetty-design.md](velocetty-design.md) §Keybinding editor UI.
  - [ ] Provide search, record, remove, and reset-to-default actions.
  - [ ] Enable export/import via JSON5.
  - [ ] Success criteria: edits flow through the command system and are
    immediately reflected in the active keymap.

### 4.3. Command palette and UI integration

- [ ] 4.3.1. Implement the command palette UI. Requires 4.1.1. See
  [velocetty-design.md](velocetty-design.md) §Command palette.
  - [ ] Provide fuzzy search and category grouping.
  - [ ] Display active keybindings and recent commands.
  - [ ] Success criteria: palette opens via command, lists commands, and invokes
    them with validation feedback.
- [ ] 4.3.2. Route menus and UI buttons through the dispatcher. Requires 4.1.1.
  See [velocetty-design.md](velocetty-design.md) §Menu and button integration.
  - [ ] Replace direct action calls with command invocations.
  - [ ] Audit existing menu entries for command coverage.
  - [ ] Success criteria: no UI action bypasses the dispatcher.
- [ ] 4.3.3. Add contextual URL menus with `Open` and `Copy URL`. Requires
  4.1.1 and 4.3.2. See [velocetty-design.md](velocetty-design.md) §URL context
  menus and [PRD](velocetty-product-requirements-document.md) §Command system
  and keybinding management.
  - [ ] Detect recognized URLs in terminal and renderer surfaces that already
    expose validated link targets.
  - [ ] Route both menu entries through `link.open` and `link.copyUrl`
    commands with validated URL arguments.
  - [ ] Success criteria: right-clicking a recognized URL shows `Open` and
    `Copy URL`, `Open` launches the external handler, and `Copy URL` copies the
    exact URL string.

## 5. Settings tab and schema-driven plugin settings

### 5.1. Settings shell and core settings

- [x] 5.1.1. Implement the settings tab shell and navigation. Requires 3.1.1.
  See [velocetty-design.md](velocetty-design.md) §Settings tab and plugin
  settings panels and [PRD](velocetty-product-requirements-document.md) §4)
  Settings tab + plugin settings panels. Decisions are recorded in
  [ADR 010](adrs/adr-0010-settings-tab-hosting-and-persistence.md) and the
  component layout in
  [settings-tab-architecture.md](settings-tab-architecture.md). Existing users
  are told what changed in
  [migration-settings-tab.md](migration-settings-tab.md).
  - [x] Add search, categories, and reset-to-default flows.
  - [x] Surface validation errors inline.
  - [x] Success criteria: core settings are editable and validated in the UI.
- [ ] 5.1.2. Expose settings commands. Requires 4.1.1. See
  [velocetty-design.md](velocetty-design.md) §Settings-driven commands.
  - [ ] Implement commands for opening settings, opening keybindings, and
    exporting configuration.
  - [ ] Success criteria: commands trigger the correct settings views without
    direct UI references.

### 5.2. Schema-driven plugin settings panels

- [ ] 5.2.1. Implement schema-to-UI rendering for plugin settings. Requires
  3.2.2. See [velocetty-design.md](velocetty-design.md) §Schema-driven plugin
  settings panels.
  - [ ] Support basic field types, validation, and defaults.
  - [ ] Provide a sectioned UI based on schema hints.
  - [ ] Success criteria: plugin panels render without custom UI code.
- [ ] 5.2.2. Implement trusted custom panels with an explicit trust model.
  Requires 5.2.1. See [velocetty-design.md](velocetty-design.md) §Optional
  custom settings panels.
  - [ ] Enforce trust checks and environment restrictions (local only).
  - [ ] Provide redacted UI state when in remote mode.
  - [ ] Success criteria: untrusted plugins cannot render custom panels.

## 6. Vertical tabs and tab decoration API

### 6.1. Vertical tabs and tab model

- [ ] 6.1.1. Implement the vertical tab rail and tab lifecycle. Requires 4.1.1.
  See [velocetty-design.md](velocetty-design.md) §Vertical tabs and tab
  decoration API.
  - [ ] Support pinning, grouping, and drag-and-drop reorder.
  - [ ] Add keyboard navigation commands for tab movement and focus.
  - [ ] Success criteria: tab state survives restart and reflects recent
    activity.

### 6.2. Tab decoration providers and merge rules

- [ ] 6.2.1. Implement slot-based tab decoration providers. Requires 1.2.2 and
  6.1.1. See [velocetty-design.md](velocetty-design.md) §Tab decoration API:
  slots and providers.
  - [ ] Define decoration context with redaction flags.
  - [ ] Evaluate providers by priority with deterministic merge rules.
  - [ ] Success criteria: multiple providers combine without UI conflicts or
    layout instability.
- [ ] 6.2.2. Provide user controls for provider precedence. Requires 6.2.1 and
  3.1.1. See [velocetty-design.md](velocetty-design.md) §User overrides.
  - [ ] Add settings for ordering and disabling providers.
  - [ ] Ensure changes take effect without restart.
  - [ ] Success criteria: precedence changes immediately alter tab decorations.

## 7. Host migration and backend abstraction

### 7.1. Protobuf protocol and WebSocket transport

- [ ] 7.1.1. Define protobuf messages and versioning strategy. Requires 1.1.1.
  See [velocetty-design.md](velocetty-design.md) §Remote frontend:
  protobuf/WebSocket protocol.
  - [ ] Cover command invocation, PTY streams, and capability negotiation.
  - [ ] Define envelope framing and error semantics.
  - [ ] Success criteria: protocol version negotiation is explicit and
    backwards-compatible.
- [ ] 7.1.2. Implement backend WebSocket server with multiplexing. Requires
  7.1.1. See [velocetty-design.md](velocetty-design.md) §Protocol goals.
  - [ ] Support multiple sessions per connection.
  - [ ] Enforce message size limits and timeouts.
  - [ ] Success criteria: WebSocket transport handles PTY throughput without
    command latency regressions.

### 7.2. Backend service contract and local shell

- [ ] 7.2.1. Define a protocol-facing backend service contract. Requires 1.1.2
  and 7.1.2. See [velocetty-design.md](velocetty-design.md) §Host migration:
  Electron to Tauri.
  - [ ] Freeze session lifecycle, event taxonomy, teardown semantics,
    structured error codes, and capability/redaction metadata without
    host-specific types.
  - [ ] Map command execution, PTY operations, config I/O, and plugin/storage
    operations to the contract.
  - [ ] Success criteria: the current backend can implement the contract
    without leaking Electron IPC, Tauri commands, or Rust-specific types into
    the frontend.
- [ ] 7.2.2. Implement a local backend service shell on the current runtime.
  Requires 7.2.1. See
  [velocetty-product-requirements-document.md](velocetty-product-requirements-document.md)
  §8) Frontend/backend segregation + remote frontend + protobuf/WebSocket
  comms.
  - [ ] Expose the protobuf/WebSocket protocol over loopback from the existing
    backend runtime.
  - [ ] Adapt current command, PTY, config, and plugin/storage services behind
    the new shell.
  - [ ] Success criteria: a local harness can drive command invocation and PTY
    lifecycle entirely through the protocol without Tauri or direct Electron
    IPC in the frontend path.
- [ ] 7.2.3. Add protocol-path parity coverage before the host swap. Requires
  2.2.2 and 7.2.2. See [velocetty-design.md](velocetty-design.md) §Host
  migration: Electron to Tauri.
  - [ ] Assert bootstrap event flows (`ready`, `session add`, and
    `update available`) through the protocol-backed shell.
  - [ ] Verify PTY batching, resize, close, restart, and exit semantics match
    the Electron path.
  - [ ] Success criteria: protocol-backed runs preserve current
    PTY/bootstrap behaviour and throughput before the Rust replacement starts.

### 7.3. Host adapter modules

- [ ] 7.3.1. Implement host adapter modules that satisfy the backend service
  contract for Electron and Tauri. Requires 7.2.2. See
  [velocetty-design.md](velocetty-design.md) §Host migration: Electron to Tauri.
  - [ ] Map command execution, PTY operations, config I/O, and plugin/storage
    operations to the contract for each host.
  - [ ] Ensure structured error propagation and teardown semantics remain
    consistent across hosts.
  - [ ] Success criteria: frontend composes against one backend contract while
    host-specific code is isolated to adapter modules.

### 7.4. Tauri PTY and packaging

- [ ] 7.4.1. Implement Rust PTY manager and integrate with the command layer.
  Requires 7.2.3 and 7.3.1. See [velocetty-design.md](velocetty-design.md)
  §Target (Tauri) approach.
  - [ ] Match session semantics to the existing batcher model.
  - [ ] Support resize, close, and restart flows.
  - [ ] Success criteria: feature parity with the Electron PTY path.
- [ ] 7.4.2. Package the app with Tauri and update strategy. Requires 7.4.1. See
  [velocetty-design.md](velocetty-design.md) §Target (Tauri) approach.
  - [ ] Define update channels and signing requirements.
  - [ ] Ensure config and plugin paths remain stable.
  - [ ] Success criteria: builds install, run, and update on macOS, Linux, and
    Windows.

## 8. Remote frontend: auth, redaction, and browser UI

This remote frontend section is limited to authentication and authorization,
content redaction, and browser UI attachment flows. Protocol definition,
loopback WebSocket transport, backend service shell work, and host-adapter
changes remain in section 7 and are out of scope here.

### 8.1. Authentication, authorization, and redaction

- [ ] 8.1.1. Implement auth and capability negotiation. Requires 7.2.2. See
  [velocetty-design.md](velocetty-design.md) §Authentication and authorization.
  - [ ] Issue and store local loopback tokens securely.
  - [ ] Bind capability sets to remote sessions.
  - [ ] Success criteria: unauthorized connections cannot invoke privileged
    commands.
- [ ] 8.1.2. Implement redaction of sensitive metadata. Requires 6.2.1 and
  8.1.1. See [velocetty-design.md](velocetty-design.md) §Redaction and
  sensitive metadata.
  - [ ] Mark redacted fields on the backend.
  - [ ] Ensure plugins and UI respect `redacted` flags.
  - [ ] Success criteria: remote UI never displays paths or hostnames without
    permission.

### 8.2. Remote browser UI

- [ ] 8.2.1. Implement a remote-capable frontend shell. Requires 7.2.2 and
  8.1.2. See [velocetty-design.md](velocetty-design.md) §Remote frontend:
  protobuf/WebSocket protocol.
  - [ ] Connect to the backend via WebSocket and perform handshake.
  - [ ] Support command invocation and PTY rendering.
  - [ ] Success criteria: a browser client can open a terminal, run commands,
    and close sessions with parity to the local UI.

## 9. Testing and quality gates

### 9.1. Shared test coverage for core primitives

- [x] 9.1.1. Add unit tests for the command system and `when` evaluator.
  Requires 1.2.1 and 1.2.2. See [velocetty-design.md](velocetty-design.md)
  §Testing.
  - [x] Include parser edge cases and error handling.
  - [x] Include precedence and conflict detection tests.
  - [x] Success criteria: coverage for new shared modules meets the code
    coverage targets in [velocetty-hyper-codebase.md](velocetty-hyper-codebase.md)
    §6.6.7.2, and failures are actionable.

### 9.2. Integration and performance tests

- [ ] 9.2.1. Add end-to-end command invocation tests. Requires 4.1.1 and 4.1.2.
  See [velocetty-design.md](velocetty-design.md) §Testing.
  - [ ] Validate palette → dispatcher → backend flows.
  - [ ] Include cancellation behaviour for long-running commands.
  - [ ] Success criteria: test suite confirms command routing is consistent
    across UI surfaces.
- [ ] 9.2.2. Add rendering and WebGL stress tests. Requires 2.1.1. See
  [velocetty-design.md](velocetty-design.md) §Performance tests.
  - [ ] Simulate high tab/pane counts with visible-only allocation.
  - [ ] Validate fallback behaviour and recovery.
  - [ ] Success criteria: no crashes, and WebGL usage stays under the maximum.
- [x] 9.2.3. Implement Architecture Decision Record 005 (ADR-005) layered
  end-to-end (E2E) strategy (Option C). See
  [ADR 005](adrs/adr-0005-enhance-e2e-testing-strategy.md).
  - [x] Keep fast-lane pull request checks in Bun with renderer readiness and
    critical console error assertions.
  - [x] Add a deep Playwright Test lane under Node.js with an interaction-path
    scenario (terminal input and rendered output).
  - [x] Run deep lane on schedule, manual trigger (`workflow_dispatch`), and
    pushes to `master` and `canary`.
  - [x] Retain deep-lane failure artefacts (stdout/stderr, renderer console,
    screenshots, and traces).
- [ ] 9.2.4. Add integration and end-to-end regression coverage for styled-jsx
  removal and CSS Modules parity. Requires 1.4.17 and 9.2.3.
  - [ ] Add assertions that renderer startup and bundled output contain no
    unresolved styled-jsx runtime imports.
  - [ ] Add migration-focused parity checks for local styles, global selectors,
    and dynamic theme values.
  - [ ] Success criteria: fast and deep end-to-end lanes pass without style
    regressions after the bridge is removed.

### 9.3. Unit-test isolation and concurrency safety

- [x] 9.3.1. Eliminate cross-suite global state leakage in unit tests. Requires
  1.1.2 and 9.1.1. See [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Replace the temporary bootstrap quarantine with injected renderer
    bootstrap seams so `test/unit/bootstrap-transport-integration.test.ts` runs
    in the shared unit suite without a dedicated Bun process.
  - [x] Remove file-scope `mock.module(...)` blast radius in suites that mutate
    shared renderer/runtime globals (`window`, `document`, transport mocks).
  - [x] Replace bootstrap module-mock wiring with explicit dependency injection
    so the dedicated-process quarantine can be removed.
  - [x] Ensure each suite that calls `setupHappyDom()` performs deterministic
    teardown in the same file and restores module mocks after use.
  - [x] Success criteria: repeated
    `bun test --randomize --seed <N> --max-concurrency=1` runs are stable with
    no order-dependent failures across at least three seeds.
- [x] 9.3.2. Restore parallel unit-test execution after isolation hardening.
  Requires 9.3.1. See [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Remove serialized Bun execution guardrails from default lint/test
    gates.
  - [x] Re-enable parallel execution in CI and local default test gates.
  - [x] Success criteria: CI and local runs pass with default Bun concurrency
    and no test timeouts caused by cross-file interference.
- [x] 9.3.3. Isolate renderer event and renderer-metric tests for explicit
  `--concurrent` runs. Requires 9.3.2. See
  [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Remove cross-test channel/listener bleed in
        `test/unit/rpc-client.test.ts`.
  - [x] Remove shared `Term.reportRenderer` transport-emission and metric-state
    bleed in `test/unit/term-report-renderer.test.ts`.
  - [x] Success criteria: targeted
    `bun test --concurrent test/unit/rpc-client.test.ts test/unit/term-report-renderer.test.ts`
    passes repeatedly with no call-count leakage between tests.
- [x] 9.3.4. Isolate filesystem bootstrap helper tests for explicit
  `--concurrent` runs. Requires 9.3.2. See
  [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Remove temporary-directory and symlink-target interference in
    `test/unit/ensure-directory-path.test.ts`.
  - [x] Keep temporary-root creation and teardown deterministic even when other
    files execute at the same time.
  - [x] Success criteria: targeted
    `bun test --concurrent test/unit/ensure-directory-path.test.ts`
    passes repeatedly with no `ENOENT` races.
- [x] 9.3.5. Isolate snapshot and CLI configuration tests from process-global
  module state for explicit `--concurrent` runs. Requires 9.3.2. See
  [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Remove snapshot bootstrap global/module-cache bleed in
    `test/unit/v8-snapshot-util.test.ts`.
  - [x] Remove config-path, plugin-config, and mocked module bleed in
    `test/unit/cli-api-behaviour.test.ts`.
  - [x] Success criteria: targeted
    `bun test --concurrent test/unit/v8-snapshot-util.test.ts test/unit/cli-api-behaviour.test.ts`
    passes 100 consecutive local runs with stable config and snapshot
    expectations.
- [x] 9.3.6. Eliminate remaining long-lived file-scope module mocks in
  concurrency hotspots. Requires 9.3.2. See
  [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Move remaining `mock.module(...)` registrations and restores in
    `test/unit/runtime-tab-provider-registration.test.ts`,
    `test/unit/command-registry-compat.test.ts`, and
    `test/unit/config-import-json5.test.ts` to per-test lifetimes where needed.
  - [x] Ensure temporary `window` installs and other global shims are restored
    after each test rather than after the whole file.
  - [x] Success criteria: hotspot suites no longer rely on `afterAll`
    restoration for process-wide mocks or globals.
- [x] 9.3.7. Replace process-global timer and logger overrides with injected
  seams in DOM-heavy unit tests. Requires 9.3.2. See
  [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Add a timer seam for `lib/components/notification.tsx` so
    `test/unit/notification.test.ts` no longer replaces
    `globalThis.setTimeout` or `globalThis.clearTimeout`.
  - [x] Add scheduler/logger seams for `app/updater.ts` so
    `test/unit/updater.test.ts` no longer replaces process-global timers or
    `console.error`.
  - [x] Success criteria: the notification and updater suites no longer mutate
    process-global timer or logger functions during their assertions.
- [x] 9.3.8. Promote `--concurrent` to the default unit-test gate after the
  explicit-concurrency fixes land. Requires 9.3.3, 9.3.4, 9.3.5, 9.3.6, and
  9.3.7. See [velocetty-design.md](velocetty-design.md) §Testing.
  - [x] Update local and CI default unit-test scripts to add `--concurrent`
    after the targeted hardening tasks above are complete.
  - [x] Keep seeded stress commands and serialized diagnostics available for
    triage after the default-gate flip.
  - [x] Success criteria:
    `bun test --concurrent --randomize --seed 2444615283 test/unit`,
    `bun test --concurrent --randomize --seed 1337 test/unit`, and
    `bun test --concurrent --randomize --seed 20260306 test/unit` all pass,
    and then `bun install`, `make build`, `make check-fmt`, `make lint`, and
    `make test` pass with `--concurrent` in the default unit-test path.
