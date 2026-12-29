/** @file Verify that Term sends the pane border colour to xterm's custom scrollbar on theme updates. */
import {type ITerminalOptions, Terminal} from '@xterm/xterm';
import {expect, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

const InstalledTerminal = Terminal;

type ThemePane = {
  props: {borderColor: string};
  term: {options: ITerminalOptions};
  handleTerminalOptionsUpdate(): void;
};

test('all xterm scrollbar states follow the border colour when only the border changes', () =>
  withTermTestHarness(({createTermInstance}) => {
    const pane = createTermInstance<ThemePane>('scrollbar');
    Object.assign(pane.props, {modifierKeys: {}, colors: {}, foregroundColor: '#abcdef'});
    const terminal = new InstalledTerminal();
    pane.term = terminal;
    try {
      for (const borderColor of ['#123456', '#789abc']) {
        pane.props = {...pane.props, borderColor};
        pane.handleTerminalOptionsUpdate();
        expect(terminal.options.overviewRuler?.width).toBe(20);
        expect(pane.term.options.theme).toMatchObject({
          foreground: '#abcdef',
          scrollbarSliderBackground: borderColor,
          scrollbarSliderHoverBackground: borderColor,
          scrollbarSliderActiveBackground: borderColor
        });
      }
    } finally {
      terminal.dispose();
    }
  }));
