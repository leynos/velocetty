# Architectural decision record (ADR) 012: Renderer CSP and custom CSS compatibility after styled-jsx removal

## Status

Accepted under the decisions in
[plan #250](https://github.com/leynos/velocetty/pull/250).

## Date

26 December 2026

## Context and problem statement

The migration to CSS Modules retained four terminal classes but replaced 53
other Hyper classes. The original plan promised wider compatibility. Existing
themes can now fail silently. Moving scripts into the application bundle also
allows a narrower Content Security Policy (CSP).

## Decision drivers

Keep user and theme styling available. Restrict script execution to shipped
code and give users actionable advice without logging their stylesheets.

## Options considered

Table 1. Script sources.

| Option               | Consequence                                                  |
| -------------------- | ------------------------------------------------------------ |
| Allow inline scripts | Preserves handlers that bypass the bundled entry             |
| Self only            | Requires external bundled scripts and blocks inline handlers |

Table 2. Style sources.

| Option                | Consequence                                     |
| --------------------- | ----------------------------------------------- |
| Restrict styles now   | Breaks injected CSS and terminal styles         |
| Defer the restriction | Keeps custom styling available during migration |

Table 3. Selector compatibility.

| Option                      | Consequence                                 |
| --------------------------- | ------------------------------------------- |
| Restore all names           | Couples new components to the old structure |
| Maintain a small public set | Requires advice for retired hooks           |

## Decision outcome

Adopt self-only scripts and deny objects, base URLs and form submissions. The
Node-enabled baseline passes the sixel smoke test without a WebAssembly
exception. Sandboxed renderers need `wasm-unsafe-eval` for the sixel decoder.
Enable that permission only with the sandbox transition and retain the ban on
JavaScript string evaluation. Defer style restrictions until injected styles
and terminal rendering have compatible replacements.

Ratify the retirement as a breaking change. Support the root, full-screen state
and four terminal classes in the [guide](../users-guide.md#custom-css). Treat
generated names as internal. Warn once when findings change, including profile
overrides. Attribute only new findings to a decorating plug-in.

### Addendum of 29 December 2026

The [D-8 outcome][d8] supersedes the timing condition above. The sandboxed
sixel probe in #435 required WebAssembly compilation. Accordingly, #435 adds
`'wasm-unsafe-eval'` to `script-src` in `app/index.html` before #441.
JavaScript string evaluation remains disabled. Deliver both changes together.
The sandboxed renderer still depends on #441 and the
[integration review](../tracking-issues.md#post-removal-hardening-review).

## Known risks and limitations

[CSSCOMPAT-001](../tracking-issues.md#csscompat-001-retired-hyper-selectors)
tracks compatibility. Lexical detection skips quoted strings, comments and URL
bodies. It cannot resolve escaped identifiers or decide whether every token
occurs in a selector. It never rewrites CSS.

[d8]: ../execplans/1-4-19-close-post-removal-hardening-tasks.md#outcomes--retrospective
