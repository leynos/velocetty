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

## Consequences

This breaks decorators that depend on Node. Authors must provide a
[browser entry](../renderer-bridge.md) and keep privileged hooks in main. A
main-process plug-in still runs with the application's authority. The bridge
does not isolate one browser decorator from another.

The sandbox requires WebAssembly compilation for default sixel decoding. Allow
`'wasm-unsafe-eval'` with this transition. Keep inline scripts and JavaScript
string evaluation blocked. The paired image test must show visible output
without renderer errors and fail without that permission.
