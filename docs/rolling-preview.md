# Rolling Electron preview

The `issue-459-rolling-preview` branch lets testers run the combined desktop
changes in
[the integration queue](https://github.com/leynos/velocetty/issues/459). Keep
this branch out of the merge queue. Each source pull request retains its own
base, review and release criteria.

## Run the preview

On Linux, build with `make build-fast` after installing dependencies. Start
`dist/linux-unpacked/hyper --ozone-platform=wayland` in a Wayland session. Omit
the flag for automatic platform selection. For Windows, dispatch Node CI on
this branch and extract the whole Windows x64 artefact before running
`velocetty-preview.cmd`. The launcher isolates Electron state. Both the preview
and the regular application read `%APPDATA%\Velocetty\config.json5` on Windows.
The launcher never seeds or overwrites settings. Preview builds are unsigned.

Under **Preferences → Terminal**, set **Shell** to `wsl.exe` and **Shell
arguments** to `["bash","-l"]` to start Bash as a login shell in WSL. Use `[]`
to pass no arguments. Once the settings reload, open a new terminal. Existing
sessions keep their original command.

Enable **Vertical tabs** in Settings or set `verticalTabs: true` inside
`config` in `config.json5`. The [rail guide](vertical-tabs-fork.md) covers
rollback. Drag a terminal tab above or below another tab, or focus it and press
Alt+Shift+Up or Alt+Shift+Down. Settings stays last. Reordering a split tab
should keep both panes alive.

## Refresh the branch

Fetch the current main branch and the heads of the following pull requests.
Compare each with the last preview's recorded revisions before integrating.

- Use #404, #406, #418, #423 and #434 for xterm.js 6.
- Include #449 for window controls, search and notifications.
- Use #460, #461, #463, #464 and #465 for scaling, Wayland and layout.
- Include #376 and #425 for external link actions.
- Use #416 and #429 for the bundled rail and reordering.
- Include the fixes for #497 and #498 and the pane transfer from #499.
  Preserve link actions when composing the terminal context menu.
- Include #479 for private state recovery and #492 and #493 for shell arguments
  and the Windows settings path. Include the Preferences editor from
  `issue-491-shell-arguments-settings` on top of #492.
- Include both #379 and #380 for shell arguments and dropped URLs. Include
  #397 for SSH launches.

Check ancestry after each restack. Merge independent tips into the preview,
including any newer parent missing from its child. If a branch was rewritten,
compare its old and new changes before carrying forward resolutions. Keep the
link provider adapter aligned with the installed xterm version. Test Settings
and the profile menu with both tab layouts.

Run the repository gates, build the packaged app, and run both fast and deep
Electron suites before publishing the next preview. Record each source revision
in the merge commit. Never merge the preview back into a source branch or use
it to close a tracked issue.
