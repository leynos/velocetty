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

/** Example: a pending remote snapshot leaves loaded modules available until the next reload. */
export function reportPluginCss(read: IpcCommands['getDeprecatedConfig'], warn: (...fields: unknown[]) => void) {
  let findings: ReturnType<typeof read>;
  try {
    findings = read();
  } catch (error) {
    // Remote errors can contain private paths. Report only the failure category.
    const pending = error instanceof Error && error.name === 'PluginCssPendingError';
    const reason = pending ? 'findings unavailable' : 'reader failed';
    warn(`Plug-in CSS ${reason}. The next plug-in reload will retry.`);
    return;
  }
  warnPluginCss(findings, warn);
}
