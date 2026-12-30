/** @file Verify the macOS single-tab strip mounts its split progress summary. */
import {expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

test('a macOS single tab renders split progress beside its title', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {userAgent: 'Macintosh', languages: ['en'], language: 'en'}
  });
  try {
    // isMac is read when this module loads; the query keeps this test separate
    // from Linux tests that import the same component in the same Bun process.
    const source = '../../lib/components/tabs-component?mac-progress-445';
    const {createTabsComponent}: typeof import('../../lib/components/tabs-component') = await import(source);
    const Tabs = createTabsComponent({
      decorate: (component) => component,
      getTabProps: () => {
        throw new Error('A single macOS tab should not render a tab item');
      },
      subscribeTabDecorationUpdates: () => () => {},
      DropdownButton: () => createElement('button', {type: 'button'})
    });
    const markup = renderToStaticMarkup(
      createElement(Tabs, {
        tabs: [
          {
            uid: 'split-tab',
            title: 'Build',
            isActive: true,
            hasActivity: false,
            progress: {kind: 'normal', value: 35, paneCount: 2, reportedCount: 1}
          }
        ],
        borderColor: '#333',
        backgroundColor: '#000',
        onChange: () => {},
        onClose: () => {},
        fullScreen: false,
        defaultProfile: 'default',
        profiles: [{name: 'default', config: {}}],
        openNewTab: () => {}
      })
    );
    expect(markup).toMatch(/<div[^>]*>Build<span[^>]*><\/span><output[^>]*>35% \(1\/2\)<\/output><\/div>/);
    expect(markup).toContain('aria-label="Progress: 35%; 1 of 2 panes reporting"');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
