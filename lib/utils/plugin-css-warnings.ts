/**
 * @file Send the main process's CSS findings to the renderer console.
 *
 * The plug-in loader reads the IPC snapshot on each load. Older payloads can
 * omit retiredHooks and still carry the legacy deprecated class list.
 */
import type {IpcCommands} from '@shared/types/common';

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

/** Example: a pending remote snapshot leaves the loaded modules available until the next reload. */
export function reportPluginCss(read: IpcCommands['getDeprecatedConfig'], warn: (...fields: unknown[]) => void) {
  let findings: ReturnType<typeof read>;
  try {
    findings = read();
  } catch {
    // Electron can wrap remote errors. Do not disclose remote exception text or claim a clean inspection.
    warn('Plug-in CSS findings unavailable. The next plug-in reload will retry.');
    return;
  }
  warnPluginCss(findings, warn);
}
