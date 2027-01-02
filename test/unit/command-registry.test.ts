/** @file Verifies command-registry keymap and handler behaviour. */
import {expect, mock, test} from 'bun:test';
import {asCommandId, type CommandDefinition} from '@shared/types/commands';
import type {IpcResult} from '@shared/types/common';
import {isString} from '@shared/types/guards';
import {isJsonObject, type JsonObject} from '@shared/types/json';
import {goldenPathCommandDefinition, GOLDEN_PATH_COMMAND_ID} from '@shared/runtime/golden-path-demo';
import {asCommandInvoker} from '../testUtils/command-transport';
import {createRendererCommandRequest} from '../testUtils/renderer-command-request';
import type {HyperDispatch} from '../../typings/hyper';

const TEST_COMMAND_PREFIX = 'test:command-registry';

let moduleInstanceCounter = 0;
const noopCommandHandler = () => {};

/** Type alias for the command-registry module to enable precise typing of dynamic imports. */
type CommandRegistryModule = typeof import('../../lib/command-registry.ts');

/**
 * Test harness exposing the command registry API plus mock helpers and state setters.
 *
 * Composes the factory-produced registry instance with test-specific controls:
 * `invokeMock` for IPC interception, `setDecoratedKeymaps`/`setRuntimeCommands`
 * for fixture injection, and `cleanup` for resource disposal.
 */
type CommandRegistryTestHarness = {
  cleanup: () => void;
  invokeMock: ReturnType<typeof mock<(channel: string, ...args: unknown[]) => Promise<IpcResult>>>;
  setDecoratedKeymaps: (keymaps: Record<string, string[]>) => void;
  setRuntimeCommands: (commands: CommandDefinition[]) => void;
  shouldPreventDefault: CommandRegistryModule['shouldPreventDefault'];
} & ReturnType<CommandRegistryModule['createCommandRegistryModule']>;

/**
 * Imports a fresh instance of the command-registry module, bypassing Bun's module cache.
 *
 * Increments a counter to generate unique query strings for each import, ensuring
 * isolated module instances required for concurrent test execution.
 *
 * @returns Promise resolving to the imported module with full type information.
 */
async function importFreshCommandRegistryModule(): Promise<CommandRegistryModule> {
  moduleInstanceCounter += 1;
  const mod = await import(`../../lib/command-registry.ts?${moduleInstanceCounter}`);
  return mod;
}

const setObjectSchemaPropertyType = (schema: JsonObject | undefined, property: string, value: string) => {
  if (!schema || !isJsonObject(schema['properties'])) {
    throw new Error(`Expected an object schema with properties before mutating ${property}.`);
  }
  const propertySchema = schema['properties'][property];
  if (!isJsonObject(propertySchema) || !isString(propertySchema['type'])) {
    throw new Error(`Expected ${property} to have a string schema type.`);
  }
  propertySchema['type'] = value;
};

/**
 * Creates an isolated test harness with mock IPC and fixture state management.
 *
 * Sets up `invokeMock` to intercept `getRuntimePluginCommands` and `getDecoratedKeymaps`
 * IPC channels, returning cloned fixture data. Returns a harness combining the
 * registry API with mock controls and state setters.
 *
 * @returns Promise resolving to the configured test harness.
 */
const createCommandRegistryTestHarness = async (): Promise<CommandRegistryTestHarness> => {
  let decoratedKeymaps: Record<string, string[]> = {};
  let runtimeCommands: CommandDefinition[] = [];

  const invokeMock = mock(async (channel: string, ...args: unknown[]): Promise<IpcResult> => {
    if (args.length > 0) {
      throw new Error(`Unexpected IPC args for channel "${channel}"`);
    }
    if (channel === 'getRuntimePluginCommands') {
      return structuredClone(runtimeCommands);
    }
    if (channel === 'getDecoratedKeymaps') {
      return structuredClone(decoratedKeymaps);
    }
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });

  const {createCommandRegistryModule: factory, shouldPreventDefault: spd} = await importFreshCommandRegistryModule();

  const moduleInstance = factory({
    closeSearch: () => () => {},
    focusActiveTerm: () => {},
    transport: {
      invoke: asCommandInvoker(invokeMock)
    }
  });

  return {
    ...moduleInstance,
    // Intentionally no-op: DI means no module-level state was mutated.
    cleanup: () => {},
    invokeMock,
    setDecoratedKeymaps: (keymaps) => {
      decoratedKeymaps = keymaps;
    },
    setRuntimeCommands: (commands) => {
      runtimeCommands = commands;
    },
    shouldPreventDefault: spd
  };
};

/**
 * Factory for creating minimal command definitions suitable for test fixtures.
 *
 * @param commandId - Unique identifier for the command (used as both id and default title).
 * @param title - Display title; defaults to the commandId if not provided.
 * @returns A minimal CommandDefinition with 'frontend' kind and the specified metadata.
 */
const createCommandDefinition = (commandId: string, title = commandId): CommandDefinition => ({
  id: asCommandId(commandId),
  kind: 'frontend',
  metadata: {
    title
  }
});

test('getRegisteredKeys flattens decorated keymaps into shortcut-command pairs', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    harness.setDecoratedKeymaps({
      'window:new': ['ctrl+shift+n', 'ctrl+alt+n'],
      'tab:new': ['ctrl+t']
    });

    const registeredKeys = await harness.getRegisteredKeys();

    expect(harness.invokeMock).toHaveBeenCalledWith('getDecoratedKeymaps');
    expect(registeredKeys).toEqual({
      'ctrl+shift+n': 'window:new',
      'ctrl+alt+n': 'window:new',
      'ctrl+t': 'tab:new'
    });
  } finally {
    harness.cleanup();
  }
});

test('getRegisteredKeys synchronizes runtime plugin command registrations', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const nonRuntimeCommandId = `${TEST_COMMAND_PREFIX}:non-runtime`;
    harness.register(createCommandDefinition(nonRuntimeCommandId, 'Non-runtime command'));

    harness.setRuntimeCommands([{...goldenPathCommandDefinition}]);
    harness.setDecoratedKeymaps({
      [GOLDEN_PATH_COMMAND_ID]: ['ctrl+alt+shift+g']
    });

    const registeredKeys = await harness.getRegisteredKeys();
    expect(registeredKeys['ctrl+alt+shift+g']).toBe(GOLDEN_PATH_COMMAND_ID);
    expect(harness.get(GOLDEN_PATH_COMMAND_ID)).toEqual(goldenPathCommandDefinition);
    expect(harness.get(nonRuntimeCommandId)).toEqual(
      createCommandDefinition(nonRuntimeCommandId, 'Non-runtime command')
    );

    harness.setRuntimeCommands([]);
    harness.setDecoratedKeymaps({});
    await harness.getRegisteredKeys();

    expect(harness.get(GOLDEN_PATH_COMMAND_ID)).toBeUndefined();
    expect(harness.get(nonRuntimeCommandId)).toEqual(
      createCommandDefinition(nonRuntimeCommandId, 'Non-runtime command')
    );
  } finally {
    harness.cleanup();
  }
});

test('registerCommandHandlers adapts legacy handlers to the request shape', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandName = `test:command:${Date.now()}`;
    harness.registerCommandHandlers({[commandName]: noopCommandHandler});

    const handler = harness.getCommandHandler(commandName);
    expect(handler).toBeFunction();

    // The stored handler is an adapter, so identity is not the contract. What
    // matters is that the legacy handler still receives the event and the
    // dispatch function it always did.
    const received: unknown[] = [];
    const dispatch = mock<HyperDispatch>(() => {});
    const triggerEvent = Object.assign(new Event('keydown'), {catched: true});
    harness.registerCommandHandlers({
      [commandName]: (event, innerDispatch) => {
        received.push(event, innerDispatch);
      }
    });

    await harness.getCommandHandler(commandName)?.(
      createRendererCommandRequest({commandId: commandName, dispatch, triggerEvent})
    );

    expect(received).toEqual([triggerEvent, dispatch]);
    expect(harness.getCommandHandler('editor:search-close')).toBeFunction();
  } finally {
    harness.cleanup();
  }
});

test('registry CRUD supports deterministic command enumeration', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    // The registry takes branded IDs, so the fixtures are branded once here
    // rather than at every call that compares against a listed ID.
    const commandA = asCommandId(`${TEST_COMMAND_PREFIX}:a`);
    const commandB = asCommandId(`${TEST_COMMAND_PREFIX}:b`);
    const commandC = asCommandId(`${TEST_COMMAND_PREFIX}:c`);

    harness.register(createCommandDefinition(commandB, 'Command B'));
    harness.register(createCommandDefinition(commandA, 'Command A'));
    harness.register(createCommandDefinition(commandC, 'Command C'));
    harness.update(createCommandDefinition(commandC, 'Command C Updated'));
    harness.remove(commandB);
    harness.register(createCommandDefinition(commandB, 'Command B Re-added'));

    const sequenceA = harness
      .list()
      .filter((command) => command.id.startsWith(TEST_COMMAND_PREFIX))
      .map((command) => command.id);

    harness.remove(commandA);
    harness.remove(commandB);
    harness.remove(commandC);

    harness.register(createCommandDefinition(commandC, 'Command C'));
    harness.register(createCommandDefinition(commandB, 'Command B'));
    harness.register(createCommandDefinition(commandA, 'Command A'));
    harness.remove(commandB);
    harness.update(createCommandDefinition(commandC, 'Command C Updated'));
    harness.register(createCommandDefinition(commandB, 'Command B Re-added'));

    const sequenceB = harness
      .list()
      .filter((command) => command.id.startsWith(TEST_COMMAND_PREFIX))
      .map((command) => command.id);

    expect(sequenceA).toEqual(sequenceB);
    expect(sequenceA).toEqual([commandA, commandB, commandC]);
  } finally {
    harness.cleanup();
  }
});

test('registry CRUD supports create/get/update/has/remove semantics', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandId = asCommandId(`${TEST_COMMAND_PREFIX}:crud:${Date.now()}`);
    const definition = createCommandDefinition(commandId, 'Initial Title');

    expect(harness.has(commandId)).toBe(false);
    expect(harness.get(commandId)).toBeUndefined();

    harness.register(definition);
    expect(harness.has(commandId)).toBe(true);
    expect(harness.get(commandId)).toEqual(definition);
    expect(
      harness
        .list()
        .filter((command) => command.id.startsWith(TEST_COMMAND_PREFIX))
        .map((command) => command.id)
    ).toContain(commandId);

    const updatedDefinition = {
      ...definition,
      defaultWhen: 'sessionCount > 0',
      metadata: {
        title: 'Updated Title'
      }
    };
    harness.update(updatedDefinition);
    expect(harness.get(commandId)).toEqual(updatedDefinition);
    expect(harness.list().find((command) => command.id === commandId)).toEqual(updatedDefinition);

    const wasRemoved = harness.remove(commandId);
    const wasAlreadyRemoved = harness.remove(commandId);
    expect(wasRemoved).toBe(true);
    expect(wasAlreadyRemoved).toBe(false);
    expect(harness.has(commandId)).toBe(false);
    expect(harness.get(commandId)).toBeUndefined();
    expect(harness.list().some((command) => command.id === commandId)).toBe(false);
  } finally {
    harness.cleanup();
  }
});

test('commandRegistry facade mirrors top-level CRUD behaviour', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandId = asCommandId(`${TEST_COMMAND_PREFIX}:facade:${Date.now()}`);
    const definition = createCommandDefinition(commandId, 'Facade Command');

    expect(harness.has(commandId)).toBe(false);
    expect(harness.get(commandId)).toBeUndefined();

    harness.commandRegistry.register(definition);
    expect(harness.commandRegistry.has(commandId)).toBe(true);
    expect(harness.commandRegistry.get(commandId)).toEqual(definition);
    expect(harness.has(commandId)).toBe(true);
    expect(harness.get(commandId)).toEqual(definition);

    const updatedDefinition = {
      ...definition,
      metadata: {
        title: 'Facade Command Updated'
      }
    };

    harness.commandRegistry.update(updatedDefinition);
    expect(harness.commandRegistry.get(commandId)).toEqual(updatedDefinition);
    expect(harness.get(commandId)).toEqual(updatedDefinition);

    const facadeListIds = harness.commandRegistry
      .list()
      .filter((command) => command.id.startsWith(TEST_COMMAND_PREFIX))
      .map((command) => command.id);

    const topLevelListIds = harness
      .list()
      .filter((command) => command.id.startsWith(TEST_COMMAND_PREFIX))
      .map((command) => command.id);

    expect(facadeListIds).toEqual(topLevelListIds);
    expect(facadeListIds).toContain(commandId);
    expect(harness.commandRegistry.validateArgs(commandId, {})).toMatchObject({ok: true});

    harness.commandRegistry.remove(commandId);
    expect(harness.commandRegistry.has(commandId)).toBe(false);
    expect(harness.commandRegistry.get(commandId)).toBeUndefined();
    expect(harness.has(commandId)).toBe(false);
    expect(harness.get(commandId)).toBeUndefined();
  } finally {
    harness.cleanup();
  }
});

test('get/list defensively clone schema and metadata definitions', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandId = asCommandId(`${TEST_COMMAND_PREFIX}:clone:${Date.now()}`);
    const definition: CommandDefinition = {
      id: commandId,
      kind: 'frontend',
      metadata: {
        title: 'Clone Test Command',
        category: 'clone-test',
        keywords: ['a', 'b']
      },
      argsSchema: {
        type: 'object',
        properties: {
          enabled: {type: 'boolean'}
        },
        required: ['enabled'],
        additionalProperties: false
      },
      resultSchema: {
        type: 'object',
        properties: {
          ok: {type: 'boolean'}
        },
        required: ['ok'],
        additionalProperties: false
      }
    };

    // Deep clone for immutable expected snapshot
    const expectedDefinition = structuredClone(definition);

    harness.register(definition);

    const fromGet = harness.get(commandId);
    expect(fromGet).toEqual(expectedDefinition);
    if (!fromGet) {
      throw new Error('Expected command to be registered');
    }

    fromGet.defaultWhen = 'mutatedExpression > 0';
    fromGet.metadata.title = 'Mutated Title';
    fromGet.metadata.keywords?.push('mutated');
    setObjectSchemaPropertyType(fromGet.argsSchema, 'enabled', 'string');
    setObjectSchemaPropertyType(fromGet.resultSchema, 'ok', 'string');

    const afterMutationGet = harness.get(commandId);
    const afterMutationListEntry = harness.list().find((command) => command.id === commandId);
    expect(afterMutationGet).toEqual(expectedDefinition);
    expect(afterMutationListEntry).toEqual(expectedDefinition);

    const firstListEntry = harness.list().find((command) => command.id === commandId);
    const secondListEntry = harness.list().find((command) => command.id === commandId);
    if (!firstListEntry || !secondListEntry) {
      throw new Error('Expected command to be present in list');
    }

    firstListEntry.metadata.title = 'Mutated List Title';
    setObjectSchemaPropertyType(firstListEntry.argsSchema, 'enabled', 'number');
    expect(secondListEntry).toEqual(expectedDefinition);
    expect(harness.get(commandId)).toEqual(expectedDefinition);
  } finally {
    harness.cleanup();
  }
});

test('validateArgs returns structured errors for invalid command arguments', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandId = asCommandId(`${TEST_COMMAND_PREFIX}:validate:${Date.now()}`);
    harness.register({
      ...createCommandDefinition(commandId, 'Validate Args'),
      argsSchema: {
        type: 'object',
        properties: {
          name: {type: 'string'},
          count: {type: 'integer', minimum: 1}
        },
        required: ['name', 'count'],
        additionalProperties: false
      }
    });

    const invalidResult = harness.validateArgs(commandId, {name: 'alpha', count: 0});
    expect(invalidResult.ok).toBe(false);
    if (invalidResult.ok) {
      throw new Error('Expected invalid args to fail validation');
    }

    expect(invalidResult.error.code).toBe('INVALID_COMMAND_ARGS');
    expect(invalidResult.error.message).toContain(commandId);
    expect(invalidResult.error.commandId).toBe(commandId);
    expect(Array.isArray(invalidResult.error.issues)).toBe(true);
    expect(invalidResult.error.issues?.length).toBeGreaterThan(0);
    expect(invalidResult.error.issues?.[0]).toMatchObject({
      instancePath: expect.any(String),
      schemaPath: expect.any(String),
      keyword: expect.any(String),
      message: expect.any(String),
      params: expect.any(Object)
    });

    expect(harness.validateArgs(commandId, {name: 'alpha', count: 2})).toMatchObject({ok: true});
  } finally {
    harness.cleanup();
  }
});

test('validateArgs returns structured errors for unknown commands', async () => {
  const harness = await createCommandRegistryTestHarness();
  try {
    const commandId = asCommandId(`${TEST_COMMAND_PREFIX}:unknown:${Date.now()}`);

    const result = harness.validateArgs(commandId, {name: 'alpha'});
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('Expected unknown command validation to fail');
    }

    expect(result.error.code).toBe('COMMAND_NOT_FOUND');
    expect(result.error.commandId).toBe(commandId);
  } finally {
    harness.cleanup();
  }
});

test('shouldPreventDefault keeps Electron role commands unblocked', async () => {
  const {shouldPreventDefault} = await importFreshCommandRegistryModule();
  expect(shouldPreventDefault('editor:copy')).toBe(false);
  expect(shouldPreventDefault('window:toggleFullScreen')).toBe(false);
  expect(shouldPreventDefault('tab:new')).toBe(true);
});
