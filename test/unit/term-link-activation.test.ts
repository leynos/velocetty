/** @file Exercise terminal link activation through the installed add-on callback. */
import {expect, test} from 'bun:test';
import {CapturedWebLinks, withTermTestHarness} from '../testUtils/term-harness';

test('a terminal link forwards its URL only when the configured key is held', () =>
  withTermTestHarness(({createTermInstance, transportMock}) => {
    const component = createTermInstance<{
      props: {webLinksActivationKey: string};
      term: object;
      openNewTerminal(container: HTMLElement): void;
    }>('links');
    component.props = {webLinksActivationKey: 'ctrl'};
    const addons: unknown[] = [];
    component.term = {
      attachCustomKeyEventHandler: () => {},
      loadAddon: (addon: unknown) => addons.push(addon),
      open: () => {},
      unicode: {}
    };
    component.openNewTerminal(document.createElement('div'));
    const links = addons.find((addon) => addon instanceof CapturedWebLinks);
    if (!links) throw new Error('The terminal omitted the web links add-on');
    const url = 'https://example.org/docs?q=one#two';
    links.activate(new globalThis.window.MouseEvent('click'), url);
    expect(transportMock.emit).not.toHaveBeenCalled();
    links.activate(new globalThis.window.MouseEvent('click', {ctrlKey: true}), url);
    expect(transportMock.emit.mock.calls).toEqual([['open external', {url}]]);
  }));
