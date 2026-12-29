/**
 * @file Bind the main-process browser handoff and deny renderer popups.
 * The window adapter supplies Electron's shell. Only fixed outcomes cross
 * the diagnostic boundary because destinations can contain private text.
 */
import {URL, fileURLToPath} from 'node:url';
import {webUrl} from './web-url';

type Failure = 'invalid-destination' | 'browser-handoff-failed' | 'renderer-popup-denied';
type Report = (reason: Failure) => void;

const handleDroppedURL = (url: string) => {
  const protocol = new URL(url).protocol;
  if (protocol === 'file:') {
    const path = fileURLToPath(url);
    return {uid: null, data: path, escaped: true};
  }
  if (protocol === 'http:' || protocol === 'https:') {
    return {uid: null, data: url};
  }
};

type Drop = NonNullable<ReturnType<typeof handleDroppedURL>>;

/** Example: pass openExternal to the RPC listener and denyPopup to the window. */
export function terminalLinks(open: (url: string) => Promise<void>, report: Report, forwardDrop: (data: Drop) => void) {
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
    navigate(event: {preventDefault(): void}, url: string) {
      const data = handleDroppedURL(url);
      if (!data) return;
      event.preventDefault();
      forwardDrop(data);
    },
    denyPopup(_request: {url: string}) {
      report('renderer-popup-denied');
      return {action: 'deny'} as const;
    }
  };
}
