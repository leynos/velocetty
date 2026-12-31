# Migrating custom CSS to Velocetty 4.0.0

The 53 retired Hyper class names no longer match in the root `css` setting,
per-profile `css` or CSS added by a plug-in through `decorateConfig`. Remove
the retired rules named in the warning and check the affected views. See
[Custom CSS](users-guide.md#custom-css) for how warnings work.

Within the `#hyper` scope, Velocetty supports `.fullScreen`, `.term_fit`,
`.term_term`, `.term_active` and `.term_wrapper`. The `.xterm*` classes belong
to xterm.js. Avoid generated names, which can change between builds.

| Retired group   | Migration                                                         |
| --------------- | ----------------------------------------------------------------- |
| Header          | No supported replacement yet.                                     |
| Tab             | No supported replacement yet.                                     |
| Tab strip       | No supported replacement yet.                                     |
| Split pane      | No layout or divider hook. Style terminal contents only.          |
| Terminal layout | Use `.term_fit`, `.term_term`, `.term_active` or `.term_wrapper`. |
| Notification    | No supported replacement.                                         |
| Application     | Use `&` for the root. Writing `#hyper` repeats the scope.         |

## All retired class names

Compare the following names with each stylesheet when a warning ends with a
count. After removing the displayed names, save the file to reveal the next
group. The scanner can also flag a name in a declaration value. Check the
context before editing.

- Header classes include `.header_appTitle`, `.header_closeWindow`,
  `.header_closeWindowLeft`, `.header_hamburgerMenuLeft`,
  `.header_hamburgerMenuRight`, `.header_header`, `.header_headerRounded`,
  `.header_maximizeWindowLeft`, `.header_minimizeWindowLeft`, `.header_shape`,
  `.header_windowControls`, `.header_windowControlsLeft`,
  `.header_windowHeader`, `.header_windowHeaderWithBorder`.

- Tab classes include `.new_tab`, `.tab_active`, `.tab_first`,
  `.tab_firstActive`, `.tab_hasActivity`, `.tab_icon`, `.tab_shape`, `.tab_tab`,
  `.tab_text`, `.tab_textActive`, `.tab_textInner`, `.tab_textLast`.

- Tab strip classes include `.tabs_borderShim`, `.tabs_borderShimUndo`,
  `.tabs_fullScreen`, `.tabs_hidden`, `.tabs_hiddenNav`, `.tabs_list`,
  `.tabs_nav`, `.tabs_title`, `.tabs_visible`.

- Split pane classes include `.splitpane_divider`, `.splitpane_pane`,
  `.splitpane_panes`, `.splitpane_shim`, `.splitpane_panes_horizontal`,
  `.splitpane_panes_vertical`, `.splitpane_divider_horizontal`,
  `.splitpane_divider_vertical`.

- Terminal layout classes include `.terms_termGroup`, `.terms_termGroupActive`,
  `.terms_terms`, `.terms_termsNotShifted`, `.terms_termsShifted`.

- Notification classes include `.notification_dismissLink`,
  `.notification_indicator`, `.notifications_view`.

- Application classes include `.hyper_main`, `.hyper_mainRounded`.

## Plug-in scripts

The renderer's content security policy blocks inline scripts, inline event
handlers and `javascript:` URLs. Move event handlers into the plug-in bundle.
Read [the users' guide](users-guide.md#other-settings-and-the-config-file) and
[the renderer CSP migration guide](migration-renderer-csp.md).
