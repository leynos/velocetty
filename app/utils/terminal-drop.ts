/**
 * @file Forward legacy file and web URL drops from a window into its session.
 * `app/ui/window.ts` wires this navigation path separately from browser
 * handoff and popup denial in `terminal-links.ts`.
 */
import {URL, fileURLToPath} from 'node:url';

type Drop = {uid: null; data: string; escaped?: boolean};

const handleDroppedURL = (url: string): Drop | undefined => {
  const protocol = new URL(url).protocol;
  if (protocol === 'file:') {
    return {uid: null, data: fileURLToPath(url), escaped: true};
  }
  if (protocol === 'http:' || protocol === 'https:') {
    return {uid: null, data: url};
  }
};

/** Binds the accepted navigation URL to the caller's session data port. */
export const terminalDrop = (forwardDrop: (data: Drop) => void) => ({
  navigate(event: {preventDefault(): void}, url: string) {
    const data = handleDroppedURL(url);
    if (!data) return;
    event.preventDefault();
    forwardDrop(data);
  }
});
