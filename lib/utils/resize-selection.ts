/** @file Preserve a stable normal-buffer selection when a vertical xterm resize clears it. */

import {
  capture,
  cellLength,
  restoredRange,
  type Marker,
  type Saved,
  type SelectionTerminal
} from './resize-selection-record';

function restore(term: SelectionTerminal, saved: Saved, markers: Marker[]) {
  if (term.rows === saved.rows || term.hasSelection()) return;
  const range = restoredRange(term, saved, markers);
  if (!range) return;
  term.select(range.start.x, range.start.y, cellLength(range, term.cols));
  if (term.getSelection() !== saved.selected) term.clearSelection();
}

/**
 * Run one synchronous fit or resize while tracking only an unambiguous range.
 * Example: resizeWithSelection(term, () => fitAddon.fit()) keeps a stable selection.
 */
export function resizeWithSelection(term: SelectionTerminal, resize: () => void) {
  const saved = capture(term);
  if (!saved) return resize();
  const markers: Marker[] = [];
  try {
    const offset = saved.first - saved.buffer.baseY - saved.buffer.cursorY;
    for (let i = 0; i < saved.lines.length; i++) {
      const marker = term.registerMarker(offset + i);
      if (!marker) break;
      markers.push(marker);
    }
    resize();
    restore(term, saved, markers);
  } finally {
    for (const marker of markers) marker.dispose();
  }
}
