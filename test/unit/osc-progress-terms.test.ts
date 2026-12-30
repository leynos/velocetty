/** @file Guard session removal against retained progress listeners. */
import {expect, mock, test} from 'bun:test';
import {setupHappyDom} from '../testUtils/happy-dom';
import {registerModuleMock} from '../testUtils/mock-module';
import {createPluginsMockExports} from '../testUtils/plugins-mock';

test('Terms disposes progress before removing a terminal session', async () => {
  const cleanup = await setupHappyDom();
  try {
    registerModuleMock('../../lib/utils/plugins', () => ({
      ...createPluginsMockExports(),
      getTermGroupProps: () => ({})
    }));
    registerModuleMock('../../lib/components/term-group', () => ({default: class {}}));
    const {default: Terms} = await import('../../lib/components/terms');
    const order: string[] = [];
    const disposeProgress = mock(() => {
      order.push('progress');
    });
    const disposeTerminal = mock(() => {
      order.push('terminal');
    });
    const view = {
      props: {sessions: {}},
      terms: {removed: {progressHandle: {dispose: disposeProgress}, term: {dispose: disposeTerminal}}}
    };
    Reflect.apply(Terms.prototype.componentDidUpdate, view, [{sessions: {removed: {}}}]);
    expect(order).toEqual(['progress', 'terminal']);
    expect(view.terms).not.toHaveProperty('removed');
    disposeProgress.mockClear();
    expect(disposeProgress).not.toHaveBeenCalled();
  } finally {
    mock.restore();
    cleanup();
  }
});
