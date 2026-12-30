/** @file Compare a mixed-width checkpoint across content, placement and cells. */
import {alternateParagraphs, logicalLines, primaryParagraphs} from './oracle';
import type {Frame} from './oracle';
import {cellDifferences} from './compare-cells';
import {placementDifferences, selectionDifferences} from './compare-placement';
import type {Checkpoint, Fit} from './compare-placement';
export type {Checkpoint} from './compare-placement';

function contentDifferences(id: Checkpoint, frame: Frame, expectedWrites: number): string[] {
  const isAlternate = id.startsWith('alternate');
  const differences: string[] = [];
  if (frame.buffer !== (isAlternate ? 'alternate' : 'normal')) differences.push('buffer type');
  if (
    JSON.stringify(logicalLines(frame.lines)) !== JSON.stringify(isAlternate ? alternateParagraphs : primaryParagraphs)
  )
    differences.push('logical lines');
  if (frame.writeCount !== expectedWrites) differences.push('unexpected application or PTY output');
  if (frame.lastPtySize !== `${frame.rows} ${frame.columns}`) differences.push('PTY size notification');
  return differences;
}

/** Example: compareReflow('primary-original', matchingFrame) returns no differences. */
export function compareReflow(id: Checkpoint, frame: Frame, expectedWrites: number, fit?: Fit): string[] {
  return [
    ...contentDifferences(id, frame, expectedWrites),
    ...selectionDifferences(id, frame.selection),
    ...placementDifferences(id, frame, fit),
    ...cellDifferences(id, frame.lines, frame.rows)
  ];
}
