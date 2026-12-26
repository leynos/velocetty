/** @file Pointer drag lifecycle for reorderable vertical tab rows. */
import type {PointerEvent as ReactPointerEvent} from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';

import type {TabMovePosition} from '@shared/tabs/reorder';
import {findDropTarget, sameTarget, scrollRailAtPointer} from './rail-geometry';
import type {Point, RailDropTarget} from './rail-geometry';

export type RailDrag = {sourceUid: string; target: RailDropTarget | null};
export type MoveRootTab = (sourceUid: string, targetUid: string, position: TabMovePosition) => void;

type Candidate = {
  sourceUid: string;
  pointerId: number;
  startX: number;
  startY: number;
  button: HTMLButtonElement;
};

const DRAG_THRESHOLD_PX = 6;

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

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, sourceUid: string) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressedClickUid.current = null;
    candidateRef.current = {
      sourceUid,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      button: event.currentTarget
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || candidate.pointerId !== event.pointerId) return;
    const point = {x: event.clientX, y: event.clientY};
    pointerRef.current = point;
    if (!dragRef.current) {
      const distance = Math.hypot(point.x - candidate.startX, point.y - candidate.startY);
      if (distance < DRAG_THRESHOLD_PX) return;
      dragRef.current = {sourceUid: candidate.sourceUid, target: null};
      setDrag(dragRef.current);
      suppressedClickUid.current = candidate.sourceUid;
    }
    event.preventDefault();
    updateTarget(point);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || candidate.pointerId !== event.pointerId) return;
    const current = dragRef.current;
    const target = current && findDropTarget(railRef.current, rowsRef.current, {x: event.clientX, y: event.clientY});
    if (current && target) onMoveTab(current.sourceUid, target.uid, target.position);
    cancel();
  };

  const shouldSelect = (uid: string) => {
    if (suppressedClickUid.current !== uid) return true;
    suppressedClickUid.current = null;
    return false;
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !candidateRef.current) return;
      event.preventDefault();
      cancel();
    };
    const onBlur = () => cancel();
    globalThis.window.addEventListener('keydown', onKeyDown);
    globalThis.window.addEventListener('blur', onBlur);
    return () => {
      globalThis.window.removeEventListener('keydown', onKeyDown);
      globalThis.window.removeEventListener('blur', onBlur);
      candidateRef.current = null;
    };
  }, [cancel]);

  useEffect(() => {
    if (!drag) return;
    let frame = 0;
    const tick = () => {
      if (scrollRailAtPointer(railRef.current, rowsRef.current, pointerRef.current)) updateTarget(pointerRef.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [drag, updateTarget]);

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
