# Velocetty vertical tabs compatibility fork

This built-in fork replaces the CSS-only
[`hyper-vertical-tabs`](https://github.com/randallsquared/hyper-vertical-tabs)
0.2.3 renderer. The upstream author is Randall Randall. The pinned upstream
revision is
[`8fe34db5f7d87482537e777bf921e85d8903e915`](https://github.com/randallsquared/hyper-vertical-tabs/commit/8fe34db5f7d87482537e777bf921e85d8903e915)
(2 October 2017). Its Unlicense text is reproduced in [LICENSE](LICENSE).

Upstream injects CSS through `decorateConfig` and refers to class names removed
by Velocetty's CSS Modules migration. The local fork replaces that stylesheet
with `rail.tsx` and `rail.module.css`; the upstream JavaScript is not executed.
The host selects either the built-in rail or the normal horizontal strip from
the `verticalTabs` config value. Both consume the host's `selectTabStrip`
order, tab decoration hook, and new-tab/profile control. The rail reserves
width for the terminal and Settings surfaces through one scoped CSS variable.
The rail's pointer and keyboard gestures call the host's root-tab reorder
action; no upstream drag code or external drop payload is loaded.

To review future upstream changes, compare the pinned revision with the
upstream repository, especially `index.js`, `package.json`, and `LICENSE`.
Record any adopted change here, update the pinned revision and licence if
needed, and run the rail unit tests and packaged Electron smoke tests. Do not
restore selectors that reach into generated CSS Module class names.

This is an interim compatibility fork. Native vertical tabs, pinning, grouping,
and full session persistence remain in roadmap item 6.1.1. Once the native rail
has equivalent behaviour, map the opt-in to it, ensure only one rail mounts,
then remove this fork after parity tests pass.
