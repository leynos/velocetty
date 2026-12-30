# ADR 015. Restrict terminal windows to named preload operations

Status: Accepted for 4.0.0 on 28 December 2026.

## Context

A terminal window renders plug-in content alongside terminal output. Giving
that document Node or remote access lets a decorator bypass the application's
checks on file access and session creation.

## Decision

Create each application window with `contextIsolation: true`, `sandbox: true`
and `nodeIntegration: false`. Remove `@electron/remote`. The preload exposes a
named browser API. Main verifies the top frame, document, payload and authority
for each operation. The transport validates replies before passing them to
application code.

## Renderer migration inventory

This inventory compares renderer source at
[baseline `ad983919`](https://github.com/leynos/velocetty/commit/ad983919) with
the implementation at
[current `cc6fa82f`](https://github.com/leynos/velocetty/commit/cc6fa82f).

- **IPC and Electron access.** At baseline, `lib/utils/ipc.ts`,
  `lib/utils/rpc.ts` and `lib/transport/electron-ipc-transport.ts` reached
  `ipcRenderer` directly; `lib/index.tsx` also passed `webFrame` into
  bootstrap. Now `preload/bridge.ts` owns those Electron objects, and
  `preload/index.ts` exposes the named API only in a main, sandboxed,
  context-isolated frame. `lib/transport/window-bridge.ts` is the renderer's
  only bridge-global reader. The old `utils/ipc` and `electron-ipc-transport`
  module paths remain as compatibility adapters over that bridge; they do not
  expose the Electron object.
- **Plugins and remote access.** Baseline `lib/utils/plugins.ts` patched the
  Node module loader and supplied a child-process shim; config and plugin
  discovery used `@electron/remote` through `lib/utils/remote-plugins.ts`. The
  remote loader and `lib/utils/ipc-child-process.ts` are removed. Main
  discovers browser `renderer.mjs` entries in `app/renderer-entries.ts`, and
  the renderer loads them with dynamic `import()` in
  `lib/utils/renderer-decorators.ts`. Main-process plugin hooks remain in
  `app/plugins.ts`. `lib/v8-snapshot-util.ts` remains in the tree but is no
  longer imported by the renderer entry.
- **Config and host information.** Baseline renderer config and platform
  access used `@electron/remote`, `process.platform` and `node:os` in
  `lib/utils/config.ts`, `lib/components/term.tsx`, `lib/index.tsx`,
  `lib/reducers/ui.ts` and `lib/utils/paste.ts`. Config now comes from the
  window snapshot through `lib/utils/config.ts`; terminal, paste and renderer
  startup use the platform accessor in `lib/transport/window-bridge.ts`. The
  reducer receives the Windows build value through `lib/actions/config.ts`. The
  `process.env.NODE_ENV` check in `lib/store/configure-store.ts` remains a
  build-time value supplied by `build/esbuild/run-esbuild.ts`.
- **Files and external links.** The baseline renderer read file metadata and
  bell data with `node:fs`, and called `shell.openExternal` directly. Bell and
  open-path operations now use `lib/transport/file-transport.ts` and the
  document-scoped handlers in `app/window-bootstrap.ts`. Renderer links emit the
  `open external` event; main handles it in `app/ui/window.ts`. The same
  bridge owns the `webFrame` zoom operation.
- **Native session work.** PTY creation and working-directory lookup already
  ran in main and remain there in `app/session.ts` and
  `app/ui/window-session-ports.ts`.

## Consequences

This breaks decorators that depend on Node. Authors must provide a
[browser entry](../renderer-bridge.md) and keep privileged hooks in main. A
main-process plug-in still runs with the application's authority. The bridge
does not isolate one browser decorator from another.

The sandbox requires WebAssembly compilation for default sixel decoding. Allow
`'wasm-unsafe-eval'` with this transition. Keep inline scripts and JavaScript
string evaluation blocked. The paired image test must show visible output
without renderer errors and fail without that permission.
