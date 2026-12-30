/** @file Test-only observer for split, scrollback and PTY identity during a packaged drag. */
import {expect} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import type {Terminal} from '@xterm/xterm';
import {railSelector} from './vertical-tab-reorder-gestures';

export const railConfig = (verticalTabs: boolean) =>
  JSON.stringify({config: {verticalTabs, disableAutoUpdates: true}, plugins: [], localPlugins: ['reorder-observer']});

// Observe the public decoration hooks in the isolated profile only. Give every
// terminal the same title so position and identity cannot be inferred from text.
export const observer = `
  exports.getTabProps = (tab, parent, props) => tab.tabType === 'settings' ? props : ({
    ...props,
    text: 'Duplicate',
    onDecorated(row) {
      if (row instanceof HTMLLIElement) row.dataset.observedRoot = tab.uid;
    }
  });
  exports.getTermProps = (uid, parent, props) => ({
    ...props,
    onDecorated(component) {
      if (component?.term?.element) component.term.element.railTerminal = component.term;
    }
  });
`;

export const verifyDragRegions = async (page: Page) => {
  const railRegion = await page
    .locator(railSelector)
    .evaluate((rail) => getComputedStyle(rail).getPropertyValue('-webkit-app-region'));
  expect(railRegion).toBe('no-drag');
  // macOS uses native window chrome instead of HeaderWindowChrome.
  if (process.platform === 'darwin') return;
  const titleRegions = await page
    .locator('header > div')
    .evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).getPropertyValue('-webkit-app-region'))
    );
  expect(titleRegions).toContain('drag');
};

const observeShells = (app: ElectronApplication) =>
  app.evaluateHandle(({BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!('sessions' in window) || !(window.sessions instanceof Map)) throw new Error('Missing session registry');
    const sessions = window.sessions;
    const originals = [...sessions].map(([uid, session]) => ({uid, session, pty: session.pty, pid: session.pty.pid}));
    return () => ({
      registry: window.sessions === sessions,
      before: originals.length,
      after: sessions.size,
      unchanged: originals.every(
        ({uid, session, pty, pid}) =>
          sessions.get(uid) === session && session.pty === pty && pid > 0 && pty.pid === pid && !session.ended
      )
    });
  });

const observeFocusedPane = async (page: Page) => {
  await page.locator('.xterm-helper-textarea:focus').waitFor({state: 'attached', timeout: 5000});
  return page.evaluateHandle(async () => {
    const focused = document.activeElement;
    const pane = focused?.closest<HTMLElement & {railTerminal?: Terminal}>('.xterm');
    const term = pane?.railTerminal;
    if (!term) throw new Error('The focused terminal was not observed');
    const terminals = [...document.querySelectorAll('.xterm')];
    const marker = 'TAB42';
    // Seed scrollback through xterm, independently of the platform's shell.
    await new Promise<void>((done) => term.write('\r\n' + marker + '\r\n'.repeat(term.rows + 3), done));
    const history = term.buffer.active;
    const findMarker = (lineCount: number) =>
      Array.from({length: lineCount}, (_, i) => history.getLine(i)?.translateToString(true)).indexOf(marker);
    if (findMarker(history.baseY) < 0) throw new Error('No scrollback marker before the drag');
    return () => ({
      focus: document.activeElement === focused,
      pane: pane.railTerminal === term,
      element: term.element === pane,
      count: terminals.length,
      nodes: terminals.every((node) => node.isConnected),
      history: term.buffer.active === history,
      // A resize can move intact scrollback into the viewport and change its
      // absolute line index; absence from the entire buffer is the loss case.
      marker: findMarker(history.length) >= 0
    });
  });
};

export const observeSplit = async (app: ElectronApplication, page: Page) => {
  const pane = await observeFocusedPane(page);
  const shells = await observeShells(app);
  return async () => {
    try {
      expect(await pane.evaluate((read) => read())).toEqual({
        focus: true,
        pane: true,
        element: true,
        count: 4,
        nodes: true,
        history: true,
        marker: true
      });
      expect(await shells.evaluate((read) => read())).toEqual({registry: true, before: 4, after: 4, unchanged: true});
    } finally {
      await pane.dispose();
      await shells.dispose();
    }
  };
};
