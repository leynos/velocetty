/** @file Pointer drag lifecycle for reorderable vertical tab rows. */
import {useCallback, useRef, useState} from 'react';

import type {TabMovePosition} from '@shared/tabs/reorder';
import {findDropTarget, sameTarget} from './rail-geometry';
import type {Point, RailDropTarget} from './rail-geometry';
import {railPointerEvents} from './rail-pointer-events';
import type {Candidate} from './rail-pointer-events';
import {useRailPointerEffects} from './use-rail-pointer-effects';

export type RailDrag = {sourceUid: string; target: RailDropTarget | null};
export type MoveRootTab = (sourceUid: string, targetUid: string, position: TabMovePosition) => void;

/** Owns pointer capture, hit testing, and cancellation for one drag. */
export function useRailPointer(onMoveTab: MoveRootTab) {
  const railRef = useRef<HTMLElement | null>(null);
  const rowsRef = useRef<HTMLUListElement | null>(null);
  const candidateRef = useRef<Candidate | null>(null);
  const dragRef = useRef<RailDrag | null>(null);
  const pointerRef = useRef<Point>({x: 0, y: 0});
  const suppressedClickUid = useRef<string | null>(null);
  const [drag, setDrag] = useState<RailDrag | null>(null);
  const cancel = useCallback(() => {
    const candidate = candidateRef.current;
    // Escape can release capture before pointer-up still synthesizes a click.
    if (dragRef.current) suppressedClickUid.current = dragRef.current.sourceUid;
    candidateRef.current = null;
    dragRef.current = null;
    setDrag(null);
    if (candidate?.button.hasPointerCapture(candidate.pointerId)) {
      candidate.button.releasePointerCapture(candidate.pointerId);
    }
  }, []);

  const updateTarget = useCallback((point: Point) => {
    const current = dragRef.current;
    if (!current) return;
    const target = findDropTarget(railRef.current, rowsRef.current, point);
    if (sameTarget(current.target, target)) return;
    const next = {sourceUid: current.sourceUid, target};
    dragRef.current = next;
    setDrag(next);
  }, []);

  const {onPointerDown, onPointerMove, onPointerUp} = railPointerEvents({
    candidateRef,
    dragRef,
    pointerRef,
    suppressedClickUid,
    railRef,
    rowsRef,
    setDrag,
    updateTarget,
    onMoveTab,
    cancel
  });

  const shouldSelect = (uid: string) => {
    if (suppressedClickUid.current !== uid) return true;
    suppressedClickUid.current = null;
    return false;
  };

  useRailPointerEffects({candidateRef, railRef, rowsRef, pointerRef, drag, cancel, updateTarget});

  return {
    railRef,
    rowsRef,
    candidateRef,
    dragRef,
    drag,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    cancel,
    shouldSelect
  };
}
