/**
 * @file Bind one terminal to the browser host without assuming that exit
 * releases its resources. The host can exit synchronously during open.
 */
import type {BrowserTerminalHost, TerminalSize} from '../../lib/transport';

type Surface = {
  write: (bytes: Uint8Array, done: () => void) => void;
  disableInput: () => void;
};

function writeOutput(surface: Surface, bytes: Uint8Array, acknowledge: () => void) {
  if (bytes.length > 0) surface.write(bytes, acknowledge);
}

/** Example: call connectSession(port, 'A', size, surface).close() on unmount. */
export function connectSession(port: BrowserTerminalHost, session: string, size: TerminalSize, surface: Surface) {
  let active = true;
  const unsubscribe = port.subscribe((event) => {
    if (!active || event.session !== session) return;
    if (event.type === 'exit') {
      surface.disableInput();
      close();
      return;
    }
    writeOutput(surface, event.bytes, () => {
      if (active) port.send({type: 'credit', session, bytes: event.bytes.length});
    });
  });
  function close() {
    if (!active) return;
    active = false;
    unsubscribe();
    port.send({type: 'close', session});
  }
  try {
    port.send({type: 'open', session, size});
  } catch (error) {
    active = false;
    unsubscribe();
    throw error;
  }
  return {close, ...inputPorts(port, session, () => active)};
}

function inputPorts(port: BrowserTerminalHost, session: string, active: () => boolean) {
  return {
    input(text: string) {
      if (active() && text.length > 0) port.send({type: 'input', session, bytes: new TextEncoder().encode(text)});
    },
    resize(next: TerminalSize) {
      if (active()) port.send({type: 'resize', session, size: next});
    }
  };
}
