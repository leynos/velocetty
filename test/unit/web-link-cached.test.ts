/** @file Verify a cached xterm observes live activation settings on remount. */
import {expect, mock, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

type CachedPane = {
  term: {options: {linkHandler?: {activate(event: MouseEvent, url: string): void}}};
  props: {isMac: boolean; webLinksActivationKey: string};
  initializeTerminal(): void;
};

type LinkHandler = NonNullable<CachedPane['term']['options']['linkHandler']>;
for (const source of ['plain', 'OSC 8']) {
  test(`cached ${source} links use the current activation modifier`, () =>
    withTermTestHarness(({createTermInstance}) => {
      const pane = createTermInstance<CachedPane>('cached');
      const invoke = mock(async () => ({status: 'ok'}));
      Object.assign(pane, {context: {dispatcher: {invoke}}});
      let plain: LinkHandler | undefined;
      let selected = false;
      const term = {
        getSelectionPosition: () => {},
        modes: {mouseTrackingMode: 'none'},
        hasSelection: () => selected,
        options: {},
        loadAddon: (addon: {open: LinkHandler['activate']}) => {
          plain = {activate: addon.open};
        }
      };
      const props = {
        ...pane.props,
        isMac: true,
        webLinksActivationKey: '',
        term,
        fitAddon: {fit: () => {}},
        searchAddon: {}
      };
      Object.assign(pane, {term, props, syncRendererForVisibility: () => {}});
      pane.initializeTerminal();
      const handler: LinkHandler | undefined = source === 'plain' ? plain : pane.term.options.linkHandler;
      if (!handler) throw new Error('Missing cached link handler');
      handler.activate(new globalThis.window.MouseEvent('click', {ctrlKey: true}), 'https://example.org/menu');
      expect(invoke).not.toHaveBeenCalled();
      const ordinary = new globalThis.window.MouseEvent('click');
      selected = true;
      handler.activate(ordinary, 'https://example.org/drag');
      selected = false;
      term.modes.mouseTrackingMode = 'vt200';
      handler.activate(ordinary, 'https://example.org/application');
      expect(invoke).not.toHaveBeenCalled();
      term.modes.mouseTrackingMode = 'none';
      handler.activate(ordinary, 'https://example.org/default');
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith(
        {id: 'link.open', args: {url: 'https://example.org/default'}, source: 'ui'},
        undefined,
        {triggerEvent: undefined}
      );
      Object.assign(pane, {props: {...props, webLinksActivationKey: 'ctrl'}});
      handler.activate(ordinary, 'https://example.org/blocked');
      expect(invoke).toHaveBeenCalledTimes(1);
      Object.assign(pane, {props: {...props, webLinksActivationKey: 'alt'}});
      const url = 'https://example.org/';
      handler.activate(new globalThis.window.MouseEvent('click'), url);
      handler.activate(new globalThis.window.MouseEvent('click', {ctrlKey: true}), url);
      expect(invoke).toHaveBeenCalledTimes(1);
      handler.activate(new globalThis.window.MouseEvent('click', {altKey: true}), url);
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(invoke).toHaveBeenCalledWith({id: 'link.open', args: {url}, source: 'ui'}, undefined, {
        triggerEvent: undefined
      });
    }));
}
