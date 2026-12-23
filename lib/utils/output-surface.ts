/** @file Adapts the mounted terminal and its DOM container to the restore coordinator. */
import type {OutputTerminal} from './terminal-output';

export type OutputSurface = {
  setVisible(visible: boolean): void;
  onRender(reveal: () => void): {dispose(): void};
  refresh(): void;
};

/** Binds one mount without changing layout or keyboard focus while hidden.
 * Example: createOutputSurface(terminal, element).setVisible(false) hides stale frames.
 */
export function createOutputSurface(terminal: OutputTerminal, element: HTMLElement): OutputSurface {
  return {
    setVisible(visible) {
      element.style.opacity = visible ? '' : '0';
    },
    onRender: (reveal) => terminal.onRender(reveal),
    refresh: () => terminal.refresh(0, terminal.rows - 1)
  };
}
