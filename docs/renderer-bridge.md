# Migrating renderer decorators for 4.0.0

This is a breaking change for plugin authors. The application no longer loads a
plugin's Node entry into the renderer. Keep main-process hooks in that entry.
Ship a browser-compatible ES module named `renderer.mjs` beside it. Export the
renderer hooks as a default object. Bundle any browser dependencies with the
entry. Use View > Reload after changing `renderer.mjs`; restart to reload
main-process hooks.

```js
export default {
  decorateTab(Tab) {
    return Tab;
  }
};
```

The browser entry has no Node integration, remote objects, process launcher, or
arbitrary IPC channel. For example, use `globalThis.velocetty.platform` to
select platform labels. The preload owns the IPC channel. Its named operations
are listed in `shared/src/ipc/bridge.ts` and `preload/bridge.ts`. The main
process checks the sending document, frame and arguments before dispatch. A
decorator can read `globalThis.profileName`, which follows its window's
validated bootstrap snapshot. The accessor does not expose the main process. A
shell and its arguments come from the configured profile. A decorator cannot
supply a replacement shell to a session request.

View > Reload keeps the active hooks while the new entries load. If the
configuration snapshot is unavailable, the active hooks stay in place. Once the
entries have loaded, the renderer unloads the old hooks and registers the
enabled decorators in the new order. A failed import or invalid default export
can reuse a previously loaded module only when both its name and entry URL
still match. Otherwise the renderer skips that entry. Disabled decorators are
removed even if another import fails. A missing package version does not hide
other plug-ins from the version list.

Dispatching `SESSION_SET_CWD` still updates renderer state. It no longer
chooses the working directory for new sessions, tabs or splits. Remove any
dependency on that side effect. Configure the profile’s working directory or
enable `preserveCWD` for the main process to resolve the active session’s
directory. An explicit directory launch requires a one-use grant from an
operating-system open request for that window.

Only install trusted plugins. Main-process hooks still run with the privileges
of the application. Decorators share the terminal document and its
capabilities, including terminal input and clipboard operations. Isolation
separates this document from Electron internals. It does not isolate decorators
from each other or protect terminal content from them.

The sandbox uses the default ligature patterns without scanning local font
files. Sixel images require the WebAssembly-specific content security policy
permission. JavaScript string evaluation and inline scripts remain disabled.
