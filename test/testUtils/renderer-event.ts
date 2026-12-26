/** @file Model one registered top-level document without starting Electron. */
import {registerRenderer} from '../../app/renderer-requests';

/** Example: pass rendererEvent() to a registered clipboard handler. */
export function rendererEvent() {
  const frame = {url: 'file:///app/index.html'};
  // SAFETY: The command gate uses only sender.mainFrame and senderFrame.url.
  const event = {sender: {mainFrame: frame}, senderFrame: frame} as Electron.IpcMainEvent;
  registerRenderer(event.sender, frame.url);
  return event;
}
