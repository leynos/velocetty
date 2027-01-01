/**
 * @file Bind the main-process browser handoff and deny renderer popups.
 * The window adapter supplies Electron's shell. Only fixed outcomes cross
 * the diagnostic boundary because destinations can contain private text.
 * `terminal-drop.ts` owns the separate `will-navigate` session-input path.
 */
import {webUrl} from './web-url';

type Failure = 'invalid-destination' | 'browser-handoff-failed' | 'renderer-popup-denied';
type Report = (reason: Failure) => void;

/** Example: pass openExternal to RPC and denyPopup to the window. */
export function terminalLinks(open: (url: string) => Promise<void>, report: Report) {
  return {
    async openExternal({url}: {url: unknown}) {
      const destination = webUrl(url);
      if (!destination) {
        report('invalid-destination');
        return;
      }
      try {
        await open(destination);
      } catch {
        report('browser-handoff-failed');
      }
    },
    denyPopup(_request: {url: string}) {
      report('renderer-popup-denied');
      return {action: 'deny'} as const;
    }
  };
}
