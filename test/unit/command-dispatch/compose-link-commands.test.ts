/**
 * @file Verify dispatcher composition registers commands through its injected
 * registry. `lib/index.tsx` supplies the captured-link commands this way.
 */
import type {HyperDispatch} from '../../../typings/hyper';
import {z} from 'zod';
import {expect, test} from 'bun:test';

import {closeSearchAction} from '../../../lib/commands/search-close';
import {composeRendererDispatcher} from '../../../lib/command-dispatch/compose';
import {createCommandRegistryModule} from '../../../lib/command-registry';
import {createLinkCommandHandlers, LINK_COPY_TEXT, linkCommandDefinitions} from '../../../lib/commands/links';

test('link command registrations are installed in the injected registry used by the dispatcher', async () => {
  const copied: string[] = [];
  const handlers = createLinkCommandHandlers({
    open: () => {},
    copy: async (text) => {
      copied.push(text);
    }
  });
  const registry = createCommandRegistryModule({
    closeSearch: closeSearchAction,
    focusActiveTerm: () => {},
    transport: {
      invoke: async () => {
        throw new Error('Unexpected host request');
      }
    }
  });
  const commandRegistrations = linkCommandDefinitions.map((definition) => ({
    definition,
    handler: handlers.get(definition.id)
  }));
  // SAFETY: This invocation only dispatches effect actions, checked before executing them.
  const dispatch = ((action: unknown) => {
    const {effect} = z.object({effect: z.function()}).parse(action);
    effect();
    return action;
  }) as HyperDispatch;
  const bundle = composeRendererDispatcher({
    registry,
    commandRegistrations,
    dispatch,
    emitHostCommand: () => {},
    getMousetrap: () => ({bind: () => {}, reset: () => {}}),
    logger: {debug: () => {}, warn: () => {}}
  });

  expect(registry.get(LINK_COPY_TEXT)).toEqual(linkCommandDefinitions.find(({id}) => id === LINK_COPY_TEXT));
  const result = await bundle.dispatcher.invoke(
    {id: LINK_COPY_TEXT, args: {text: 'Build log ✓'}, source: 'ui'},
    undefined,
    {triggerEvent: undefined}
  );

  expect(result).toEqual({status: 'ok', value: null});
  expect(copied).toEqual(['Build log ✓']);
});
