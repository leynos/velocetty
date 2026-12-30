/** @file Model one registered top-level document without starting Electron. */
import type {RendererDocumentEvent, RendererDocumentOwner} from '../../app/renderer-requests';

/** Example: pass rendererEvent() to a handler and ownsRendererEvent(event) as its owner port. */
export function rendererEvent() {
  const frame = {url: 'file:///app/index.html'};
  // SAFETY: Test handlers read only sender identity and this main-frame identity.
  return {sender: {id: 17, mainFrame: frame}, senderFrame: frame} as Electron.IpcMainEvent;
}

/** Example: a sibling frame or a different sender is refused by this owner port. */
export function ownsRendererEvent(expected: RendererDocumentEvent): RendererDocumentOwner {
  return (event) =>
    event.sender === expected.sender &&
    event.senderFrame === expected.senderFrame &&
    event.senderFrame === event.sender.mainFrame;
}
