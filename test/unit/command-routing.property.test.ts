/** @file Checks requester routing through refreshed command dispatchers. */
import {expect, mock, test} from 'bun:test';
import fc from 'fast-check';

import type {BrowserWindow} from 'electron';
import {createCommandTable, createReloadableDispatcher} from '../../app/commands';
import {bindRendererCommands} from '../../app/commands/renderer-command';
import {asCommandId} from '../../app/utils/shared-ids';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type WindowId = 'requester' | 'first' | 'second';
type Command = 'window:openConfigFile' | 'pane:splitRight';
type RouteAction =
  | {readonly kind: 'focus'; readonly target: 'first' | 'second' | null}
  | {readonly kind: 'destroy-window'; readonly target: WindowId}
  | {readonly kind: 'command'; readonly command: Command};

/** Casts the structural RPC slice used by these command tests. */
const asCommandWindow = <TDouble>(windowDouble: TDouble): BrowserWindow => {
  // SAFETY: tests route only through `isDestroyed` and `rpc.emit` on this double.
  return windowDouble as BrowserWindow;
};

/** Records only the RPC surface the command handlers use. */
const createRouteWindow = (id: WindowId) => {
  let isDestroyed = false;
  const events: Array<{channel: string; payload: unknown[]}> = [];
  const emit = (channel: string, ...payload: unknown[]) => {
    events.push({channel, payload});
    return true;
  };
  const window = {
    isDestroyed: () => isDestroyed,
    rpc: {emit}
  };

  return {
    events,
    setDestroyed: (next: boolean) => {
      isDestroyed = next;
    },
    window: asCommandWindow(window),
    id
  };
};

/** Builds a real table with a deterministic editor result and no other effects. */
const createTable = (openConfig: () => Promise<boolean>) =>
  createCommandTable({
    addSystemContextMenu: () => {},
    getGoldenPathMessage: () => 'unused',
    installCLI: () => {},
    isHamburgerMenuEnabled: () => false,
    markerSink: () => {},
    openConfig,
    openSettingsWindow: () => {},
    openWindow: () => {},
    popupApplicationMenu: () => {},
    profileNames: ['default'],
    removeSystemContextMenu: () => {},
    updatePlugins: () => {}
  });

/** Lets the command's promise-based editor report finish before the next step. */
const settleEditorResult = () => new Promise((resolve) => setTimeout(resolve, 0));

const routeActionArbitrary: fc.Arbitrary<RouteAction> = fc.oneof(
  fc.record({
    kind: fc.constant('focus' as const),
    target: fc.constantFrom<'first' | 'second' | null>('first', 'second', null)
  }),
  fc.record({
    kind: fc.constant('destroy-window' as const),
    target: fc.constantFrom<WindowId>('requester', 'first', 'second')
  }),
  fc.record({
    kind: fc.constant('command' as const),
    command: fc.constantFrom<Command>('window:openConfigFile', 'pane:splitRight')
  })
);

type ExpectedRoutes = Record<WindowId, Array<{channel: string; payload: unknown[]}>>;
type FocusTarget = 'first' | 'second' | null;

/** Binds real command and reloadable dispatchers to deterministic RPC doubles. */
const createGeneratedRouteHarness = () => {
  const requester = createRouteWindow('requester');
  const first = createRouteWindow('first');
  const second = createRouteWindow('second');
  const byId = {first, second} as const;
  const dispatcher = createReloadableDispatcher(createTable(async () => false));
  dispatcher.refresh(createTable(async () => true));
  let focused: FocusTarget = null;
  const currentFocus = () => (focused !== null && byId[focused].window.isDestroyed() ? null : focused);
  let routeCommand: ((command: string) => void) | undefined;
  const rpc = {
    on: mock((_event: 'command', handler: (command: string) => void) => {
      routeCommand = handler;
    })
  };
  bindRendererCommands(
    rpc,
    requester.window,
    () => {
      const target = currentFocus();
      return target === null ? null : byId[target].window;
    },
    dispatcher.dispatch
  );
  const handle = routeCommand;
  if (!handle) throw new Error('renderer command binding did not register its handler');

  return {
    byId,
    focused: currentFocus,
    handle,
    requester,
    setFocused: (target: FocusTarget) => {
      focused = target;
    },
    destroy: (target: WindowId) => {
      if (target === 'requester') requester.setDestroyed(true);
      else byId[target].setDestroyed(true);
    }
  };
};

/** Records the one destination a command should reach. */
const expectCommandRoute = (
  command: Command,
  harness: ReturnType<typeof createGeneratedRouteHarness>,
  expected: ExpectedRoutes
) => {
  if (command === 'window:openConfigFile' && !harness.requester.window.isDestroyed()) {
    expected.requester.push({channel: 'config editor result', payload: [{opened: true}]});
    return;
  }
  if (command === 'pane:splitRight') {
    const focused = harness.focused();
    if (focused !== null) expected[focused].push({channel: 'split request vertical', payload: [{}]});
  }
};

/** Routes a command step through the bound renderer and records its oracle. */
const applyCommandAction = async (
  action: Extract<RouteAction, {kind: 'command'}>,
  harness: ReturnType<typeof createGeneratedRouteHarness>,
  expected: ExpectedRoutes
) => {
  expectCommandRoute(action.command, harness, expected);
  harness.handle(action.command);
  await settleEditorResult();
};

/** Advances the expected and observed route for one generated action. */
const applyRouteAction = (
  action: RouteAction,
  harness: ReturnType<typeof createGeneratedRouteHarness>,
  expected: ExpectedRoutes
) => {
  if (action.kind === 'focus') return harness.setFocused(action.target);
  if (action.kind === 'destroy-window') return harness.destroy(action.target);
  return applyCommandAction(action, harness, expected);
};

/** Compares a generated trace with the routing invariants. */
const assertGeneratedRouteTrace = async (actions: readonly RouteAction[]) => {
  const harness = createGeneratedRouteHarness();
  const expected: ExpectedRoutes = {requester: [], first: [], second: []};
  for (const action of actions) await applyRouteAction(action, harness, expected);
  expect(harness.requester.events).toEqual(expected.requester);
  expect(harness.byId.first.events).toEqual(expected.first);
  expect(harness.byId.second.events).toEqual(expected.second);
};

test('a refreshed reloadable dispatcher preserves requester routing and focus routing', async () => {
  const focused = createRouteWindow('first');
  const requester = createRouteWindow('requester');
  const commands = createReloadableDispatcher(createTable(async () => false));
  const dispatch = commands.dispatch;
  commands.refresh(createTable(async () => true));

  dispatch(asCommandId('window:openConfigFile'), focused.window, requester.window);
  await settleEditorResult();
  dispatch(asCommandId('pane:splitRight'), focused.window, requester.window);

  expect(requester.events).toEqual([{channel: 'config editor result', payload: [{opened: true}]}]);
  expect(focused.events).toEqual([{channel: 'split request vertical', payload: [{}]}]);
});

test('generated focus, command, and requester-lifecycle sequences preserve routing', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(routeActionArbitrary, {minLength: 1, maxLength: 30}), assertGeneratedRouteTrace),
    {numRuns: fastCheckRunCount()}
  );
});
