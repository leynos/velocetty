# Migrating custom CSS to Velocetty 4.0.0

The 49 retired Hyper class names no longer match in the root `css` setting,
per-profile `css` or CSS added by a plug-in through `decorateConfig`. Remove
the retired rules named in the warning and check the affected views. See
[Custom CSS](users-guide.md#custom-css) for how warnings work.

Velocetty supports `#hyper`, `.fullScreen`, `.term_fit`, `.term_term`,
`.term_active` and `.term_wrapper`. The `.xterm*` classes belong to xterm.js.
Avoid generated names, which can change between builds.

| Retired group   | Migration                                                         |
| --------------- | ----------------------------------------------------------------- |
| Header          | No supported replacement yet.                                     |
| Tab             | No supported replacement yet.                                     |
| Tab strip       | No supported replacement yet.                                     |
| Split pane      | Use the supported terminal hooks for pane styling.                |
| Terminal layout | Use `.term_fit`, `.term_term`, `.term_active` or `.term_wrapper`. |
| Notification    | No supported replacement.                                         |
| Application     | Scope application rules to `#hyper`.                              |

## Plug-in scripts

The renderer's content security policy blocks inline scripts, inline event
handlers and `javascript:` URLs. Move event handlers into the plug-in bundle.
Read [the users' guide](users-guide.md#other-settings-and-the-config-file) and
[the renderer CSP migration guide](migration-renderer-csp.md).
