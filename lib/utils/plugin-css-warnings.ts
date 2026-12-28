/**
 * @file Send the main process's CSS findings to the renderer console.
 *
 * The plug-in loader reads the IPC snapshot on each load. Older payloads can
 * omit retiredHooks and still carry the legacy deprecated class list.
 */
import type {IpcCommands, PluginCssReaderResult} from '@shared/types/common';

/** Example: warnPluginCss(plugins.getDeprecatedConfig(), console.warn) lists affected plug-ins. */
export function warnPluginCss(
  findings: ReturnType<IpcCommands['getDeprecatedConfig']>,
  warn: (...fields: unknown[]) => void
) {
  for (const [name, {css, retiredHooks}] of Object.entries(findings)) {
    if (retiredHooks?.length) warn('Retired CSS selectors in plugin', name, retiredHooks);
    if (css.length > 0) warn(`Warning: "${name}" plugin uses some deprecated CSS classes (${css.join(', ')}).`);
  }
}

// The remote bridge can wrap a pending error. Treat any unavailable result as pending for this load only.
function readPluginCss(read: IpcCommands['getDeprecatedConfig']): PluginCssReaderResult {
  try {
    return {kind: 'ready', findings: read()};
  } catch {
    return {kind: 'pending'};
  }
}

/** Example: a pending remote snapshot leaves the loaded modules available until the next reload. */
export function reportPluginCss(read: IpcCommands['getDeprecatedConfig'], warn: (...fields: unknown[]) => void) {
  const snapshot = readPluginCss(read);
  if (snapshot.kind === 'pending') {
    warn('Plug-in CSS findings unavailable. The next plug-in reload will retry.');
    return;
  }
  warnPluginCss(snapshot.findings, warn);
}
