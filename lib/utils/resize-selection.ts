/** @file Preserve a stable logical-line selection when a vertical xterm resize clears it. */

import {capture, unchangedRecord, type Marker, type Saved, type SelectionTerminal} from './resize-selection-record';

function restore(term: SelectionTerminal, saved: Saved, markers: Marker[]) {
  if (term.rows === saved.rows || term.hasSelection()) return;
  const {x, y} = saved.range.start;
  // An identical neighbouring record cannot establish identity after a trim.
  if (!unchangedRecord(term, saved, markers)) return;
  term.select(x, y, saved.length);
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
    const offset = saved.range.start.y - saved.buffer.baseY - saved.buffer.cursorY;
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
