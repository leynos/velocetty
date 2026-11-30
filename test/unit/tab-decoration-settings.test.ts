/**
 * @file The settings tab takes no decoration from any provider.
 *
 * Built-in decoration providers describe terminals: they read shell state that
 * the settings pseudo-tab does not have. The resolver therefore answers an
 * empty decoration for a settings context without consulting the registry.
 */
import {expect, test} from 'bun:test';

import {
  asTabDecorationProviderId,
  asTabId,
  resolveTabDecoration,
  tabDecorationProviders
} from '../../lib/utils/tab-decoration-providers';

test('only terminal tabs take decoration', () => {
  const contexts: Array<string | undefined> = [];
  const unregister = tabDecorationProviders.register({
    id: asTabDecorationProviderId('tab-type-probe'),
    priority: 0,
    provideDecoration: (context) => {
      contexts.push(context.tabType);
      return {title: 'decorated'};
    }
  });
  const context = {
    tabId: asTabId('tab-1'),
    tabIndex: 0,
    active: true,
    hasActivity: false,
    title: 'Shell'
  };
  try {
    expect(resolveTabDecoration({...context, tabType: 'settings'})).toEqual({});
    expect(resolveTabDecoration({...context, tabType: 'terminal'})).toEqual({title: 'decorated'});
    expect(contexts).toEqual(['terminal']);
  } finally {
    unregister();
  }
});
