/** @file Verify a cached xterm observes live activation settings on remount. */
import {expect, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

type CachedPane = {
  term: {options: {linkHandler?: {activate(event: MouseEvent, url: string): void}}};
  props: {webLinksActivationKey: string};
  initializeTerminal(): void;
};

type LinkHandler = NonNullable<CachedPane['term']['options']['linkHandler']>;
for (const source of ['plain', 'OSC 8']) {
  test(`cached ${source} links use the current activation modifier`, () =>
    withTermTestHarness(({createTermInstance, transportMock}) => {
      const pane = createTermInstance<CachedPane>('cached');
      let plain: LinkHandler | undefined;
      const term = {
        options: {},
        loadAddon: (addon: LinkHandler) => {
          plain = addon;
        }
      };
      const props = {...pane.props, webLinksActivationKey: '', term, fitAddon: {fit: () => {}}, searchAddon: {}};
      Object.assign(pane, {term, props, syncRendererForVisibility: () => {}});
      pane.initializeTerminal();
      const handler: LinkHandler | undefined = source === 'plain' ? plain : pane.term.options.linkHandler;
      if (!handler) throw new Error('Missing cached link handler');
      const ordinary = new globalThis.window.MouseEvent('click');
      handler.activate(ordinary, 'https://example.org/default');
      expect(transportMock.emit).toHaveBeenCalledTimes(1);
      expect(transportMock.emit).toHaveBeenCalledWith('open external', {url: 'https://example.org/default'});
      Object.assign(pane, {props: {...props, webLinksActivationKey: 'ctrl'}});
      handler.activate(ordinary, 'https://example.org/blocked');
      expect(transportMock.emit).toHaveBeenCalledTimes(1);
      Object.assign(pane, {props: {...props, webLinksActivationKey: 'alt'}});
      const url = 'https://example.org/';
      handler.activate(new globalThis.window.MouseEvent('click'), url);
      handler.activate(new globalThis.window.MouseEvent('click', {ctrlKey: true}), url);
      expect(transportMock.emit).toHaveBeenCalledTimes(1);
      handler.activate(new globalThis.window.MouseEvent('click', {altKey: true}), url);
      expect(transportMock.emit).toHaveBeenCalledTimes(2);
      expect(transportMock.emit).toHaveBeenCalledWith('open external', {url});
    }));
}
