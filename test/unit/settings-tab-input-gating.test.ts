/**
 * @file The settings surface's command gate.
 *
 * The table is driven by the platform keymaps, so a command added without a
 * classification fails here rather than leaking a keystroke to the hidden
 * terminal. The same table with the surface inactive proves the gate is not
 * vacuous.
 */
import {describe, expect, test} from 'bun:test';

import darwinKeymap from '../../app/keymaps/darwin.json';
import linuxKeymap from '../../app/keymaps/linux.json';
import win32Keymap from '../../app/keymaps/win32.json';
import {asCommandId, type CommandDefinition, type CommandId} from '@shared/types/commands';
import type {JsonValue} from '@shared/types/json';
import {isAllowedOnSettingsSurface, isSettingsSurfaceGated} from '../../lib/settings/surface-command-gate';
import {
  createSettingsSurfaceCatalogue,
  createSettingsSurfaceExecutor,
  type SettingsSurfaceController
} from '../../lib/command-dispatch/adapters/settings-surface';

import {createCommandDispatcher} from '../../lib/command-dispatch/dispatcher';
import type {CommandCatalogue, CommandExecutor, ExecutionStart} from '../../lib/command-dispatch/ports';
import {createDispatcherFakes} from '../testUtils/command-dispatcher-fakes';

const definitionOf = (id: CommandId): CommandDefinition => ({
  id,
  metadata: {title: id},
  kind: 'frontend'
});

/** A catalogue that knows every keymap command and nothing else. */
const fakeCatalogue = (commands: readonly CommandId[]): CommandCatalogue => {
  const known = new Set<string>(commands);
  return {
    get: (id) => (known.has(id) ? definitionOf(id) : undefined),
    validateArgs: () => ({ok: true}),
    validateResult: () => ({ok: true})
  };
};

/** A controller whose state a test sets directly. */
const surfaceOf = (isActive: boolean): SettingsSurfaceController & {closed: () => number} => {
  let closes = 0;
  return {
    isActive: () => isActive,
    closeTab: () => {
      closes += 1;
    },
    closed: () => closes
  };
};

/** Records what reached the inner executor. */
const recordingExecutor = () => {
  const started: CommandId[] = [];
  const executor: CommandExecutor<null> = {
    routeOf: () => 'renderer',
    start: (invocation): ExecutionStart => {
      started.push(invocation.id);
      return {kind: 'rendererStarted', completion: Promise.resolve<JsonValue | undefined>(null)};
    }
  };
  return {executor, started};
};

const keymapCommands = (): readonly CommandId[] => {
  const commands = new Set<string>();
  for (const keymap of [darwinKeymap, linuxKeymap, win32Keymap]) {
    for (const command of Object.keys(keymap)) {
      commands.add(command);
    }
  }
  return [...commands].toSorted().map((command) => asCommandId(command));
};

const invocationOf = (id: CommandId) => ({id, args: null, source: 'keybinding' as const});

describe('settings surface input gating', () => {
  test('every keymap command is classified', () => {
    const unclassified = keymapCommands().filter(
      (command) => !isAllowedOnSettingsSurface(command) && !isSettingsSurfaceGated(command) && command !== 'pane:close'
    );
    expect(unclassified).toEqual([]);
  });

  test('every gated keymap command is disabled while settings is active', () => {
    const commands = keymapCommands();
    const catalogue = createSettingsSurfaceCatalogue(fakeCatalogue(commands), surfaceOf(true));

    const leaking = commands.filter(
      (command) => isSettingsSurfaceGated(command) && catalogue.get(command)?.defaultWhen !== 'false'
    );
    expect(leaking).toEqual([]);
  });

  test('no gated command executes while settings is active', async () => {
    const surface = surfaceOf(true);
    const inner = recordingExecutor();
    const executor = createSettingsSurfaceExecutor(inner.executor, surface);

    const results = keymapCommands()
      .filter((command) => isSettingsSurfaceGated(command))
      .map((command) => executor.start(invocationOf(command), null, new AbortController().signal, null));

    await Promise.allSettled(
      results.map((started) => (started.kind === 'rendererStarted' ? started.completion : null))
    );

    expect(results.every((started) => started.kind === 'rendererStarted')).toBe(true);
    expect(inner.started).toEqual([]);
  });

  test('a plugin invocation of a gated command settles through the dispatcher', async () => {
    const command = asCommandId('editor:search-close');
    const fakes = createDispatcherFakes({
      commands: {[command]: {definition: definitionOf(command), handlerValue: null}}
    });
    const surface = surfaceOf(true);
    const dispatcher = createCommandDispatcher({
      ...fakes.ports,
      catalogue: createSettingsSurfaceCatalogue(fakes.ports.catalogue, surface),
      executor: createSettingsSurfaceExecutor(fakes.ports.executor, surface)
    });

    const result = await dispatcher.invoke({id: command, args: null, source: 'plugin'});

    expect(result).toMatchObject({status: 'error', error: {code: 'COMMAND_EXECUTION_FAILED'}});
    expect(fakes.handlerCalls).toHaveLength(0);
  });

  test('pane:close closes the settings tab instead of a pane', () => {
    const surface = surfaceOf(true);
    const inner = recordingExecutor();
    const executor = createSettingsSurfaceExecutor(inner.executor, surface);

    const started = executor.start(invocationOf(asCommandId('pane:close')), null, new AbortController().signal, null);

    expect(started).toMatchObject({kind: 'rendererStarted'});
    expect(surface.closed()).toBe(1);
    expect(inner.started).toEqual([]);
  });

  test('allowed commands still reach the inner executor', () => {
    const surface = surfaceOf(true);
    const inner = recordingExecutor();
    const executor = createSettingsSurfaceExecutor(inner.executor, surface);
    const allowed = ['tab:next', 'tab:new', 'window:preferences', 'zoom:in'].map((id) => asCommandId(id));

    for (const command of allowed) {
      executor.start(invocationOf(command), null, new AbortController().signal, null);
    }

    expect(inner.started).toEqual(allowed);
  });

  test('the same commands reach the terminal surface when settings is inactive', () => {
    const surface = surfaceOf(false);
    const inner = recordingExecutor();
    const executor = createSettingsSurfaceExecutor(inner.executor, surface);
    const gated = keymapCommands().filter((command) => isSettingsSurfaceGated(command));

    for (const command of gated) {
      executor.start(invocationOf(command), null, new AbortController().signal, null);
    }

    expect(inner.started).toEqual(gated);
  });
});
