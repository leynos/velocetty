/**
 * @file Admission and execution policy for the settings tab's active surface.
 *
 * Responsibilities:
 * - Disable every command the settings surface must not run, before admission,
 *   so a keybinding's key passes through to the focused field instead of being
 *   swallowed by a command that would reach the hidden terminal.
 * - Close the settings tab when `pane:close` runs while settings owns input,
 *   and refuse a command that reached execution through a non-affordance
 *   source (a plugin or a remote caller).
 *
 * Invariants:
 * - A gated command's definition reports `defaultWhen: 'false'` while settings
 *   is active, so the dispatcher's own admission refuses it with
 *   `COMMAND_DISABLED`; that is what lets the binder leave the key alone.
 * - The controller reads the surface state on every call. The composition root
 *   supplies it from the Redux store, so no module here caches a stale flag.
 *
 * Usage:
 * - `compose.ts` wraps the registry catalogue and the renderer executor.
 *
 * Related modules:
 * - `../ports.ts` declares `CommandCatalogue` and `CommandExecutor`.
 * - `../../settings/surface-command-gate.ts` owns the allow-list.
 */
import {isSettingsSurfaceGated} from '../../settings/surface-command-gate';

import type {CommandId, CommandInvocation} from '@shared/types/commands';
import type {JsonValue} from '@shared/types/json';
import type {CommandCatalogue, CommandExecutor, ExecutionRoute, ExecutionStart} from '../ports';

/** What the dispatcher needs to know about the settings surface. */
export interface SettingsSurfaceController {
  /** Reads the current surface state; never cached. */
  isActive(): boolean;
  /** Closes the settings tab, as `pane:close` does while it is active. */
  closeTab(): void;
}

/** A controller for a renderer with no settings surface wired. */
export const NO_SETTINGS_SURFACE: SettingsSurfaceController = {
  isActive: () => false,
  closeTab: () => {}
};

/** Whether a command must be disabled while the settings surface owns input. */
const isGatedWhileActive = (id: CommandId, surface: SettingsSurfaceController): boolean =>
  surface.isActive() && isSettingsSurfaceGated(id);

/**
 * Wraps the command catalogue so gated commands are disabled while active.
 *
 * @param inner - The real catalogue.
 * @param surface - The settings surface controller.
 * @returns A catalogue with the same lookups and validators.
 */
export const createSettingsSurfaceCatalogue = (
  inner: CommandCatalogue,
  surface: SettingsSurfaceController
): CommandCatalogue => ({
  get: (id) => {
    const definition = inner.get(id);
    if (!definition || !isGatedWhileActive(id, surface)) {
      return definition;
    }
    // The dispatcher consults `defaultWhen` only for affordance sources, which
    // is exactly the user-driven path this gate protects.
    return {...definition, defaultWhen: 'false'};
  },
  validateArgs: (id, args) => inner.validateArgs(id, args),
  validateResult: (id, value) => inner.validateResult(id, value)
});

/**
 * Wraps the executor so execution honours the settings surface.
 *
 * `pane:close` closes the tab; any other gated command that reached execution
 * through a source the admission gate does not cover settles as a rejected
 * completion. Rejecting rather than throwing matters: the machine is already
 * executing, so a throw from the executor would leave the caller's promise
 * unsettled, while a rejected completion follows the handler-rejection path.
 *
 * @param inner - The real executor.
 * @param surface - The settings surface controller.
 * @returns An executor with the same routing.
 */
/** What the surface requires of one command at execution time. */
type SurfaceVerdict = 'run' | 'close-tab' | 'refuse';

/** Classifies an invocation against the surface, without side effects. */
const surfaceVerdictOf = (id: CommandId, surface: SettingsSurfaceController): SurfaceVerdict => {
  if (!surface.isActive()) {
    return 'run';
  }
  if (id === 'pane:close') {
    return 'close-tab';
  }
  return isSettingsSurfaceGated(id) ? 'refuse' : 'run';
};

export const createSettingsSurfaceExecutor = <TContext>(
  inner: CommandExecutor<TContext>,
  surface: SettingsSurfaceController
): CommandExecutor<TContext> => ({
  routeOf: (id): ExecutionRoute => inner.routeOf(id),
  start: (
    invocation: CommandInvocation,
    args: JsonValue,
    signal: AbortSignal,
    context: TContext | undefined
  ): ExecutionStart => {
    const verdict = surfaceVerdictOf(invocation.id, surface);
    if (verdict === 'close-tab') {
      surface.closeTab();
      // The tab close is the effect; a null result is the machine's "done".
      return {kind: 'rendererStarted', completion: Promise.resolve<JsonValue | undefined>(null)};
    }
    if (verdict === 'refuse') {
      return {
        kind: 'rendererStarted',
        completion: Promise.reject(new Error(`Command ${invocation.id} is not available while settings owns input`))
      };
    }
    return inner.start(invocation, args, signal, context);
  }
});
