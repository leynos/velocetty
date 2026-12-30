/** @file Pointer event transitions for a vertical tab drag gesture. */
import type {Dispatch, PointerEvent as ReactPointerEvent, RefObject, SetStateAction} from 'react';
import {findDropTarget} from './rail-geometry';
import type {Point} from './rail-geometry';
import type {MoveRootTab, RailDrag} from './use-rail-pointer';

export type Candidate = {
  sourceUid: string;
  pointerId: number;
  startX: number;
  startY: number;
  button: HTMLButtonElement;
};

type PointerContext = {
  candidateRef: RefObject<Candidate | null>;
  dragRef: RefObject<RailDrag | null>;
  pointerRef: RefObject<Point>;
  suppressedClickUid: RefObject<string | null>;
  railRef: RefObject<HTMLElement | null>;
  rowsRef: RefObject<HTMLUListElement | null>;
  setDrag: Dispatch<SetStateAction<RailDrag | null>>;
  updateTarget: (point: Point) => void;
  onMoveTab: MoveRootTab;
  cancel: () => void;
};

const DRAG_THRESHOLD_PX = 6;

const pointerDown = (event: ReactPointerEvent<HTMLButtonElement>, sourceUid: string, context: PointerContext) => {
  if (event.button !== 0 || !event.isPrimary) return;
  if (event.pointerType === 'touch') return;
  context.suppressedClickUid.current = null;
  context.candidateRef.current = {
    sourceUid,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    button: event.currentTarget
  };
  event.currentTarget.setPointerCapture(event.pointerId);
};

const pointerMove = (event: ReactPointerEvent<HTMLButtonElement>, context: PointerContext) => {
  const candidate = context.candidateRef.current;
  if (!candidate || candidate.pointerId !== event.pointerId) return;
  const point = {x: event.clientX, y: event.clientY};
  context.pointerRef.current = point;
  if (!context.dragRef.current) {
    const distance = Math.hypot(point.x - candidate.startX, point.y - candidate.startY);
    if (distance < DRAG_THRESHOLD_PX) return;
    context.dragRef.current = {sourceUid: candidate.sourceUid, target: null};
    context.setDrag(context.dragRef.current);
  }
  event.preventDefault();
  context.updateTarget(point);
};

const pointerUp = (event: ReactPointerEvent<HTMLButtonElement>, context: PointerContext) => {
  const candidate = context.candidateRef.current;
  if (!candidate || candidate.pointerId !== event.pointerId) return;
  const current = context.dragRef.current;
  const target =
    current &&
    findDropTarget(context.railRef.current, context.rowsRef.current, {
      x: event.clientX,
      y: event.clientY
    });
  // Only a completed pointer sequence can synthesize a click after a drag.
  if (current) context.suppressedClickUid.current = candidate.sourceUid;
  if (current && target) context.onMoveTab(current.sourceUid, target.uid, target.position);
  context.cancel();
};

export const railPointerEvents = (context: PointerContext) => ({
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>, sourceUid: string) =>
    pointerDown(event, sourceUid, context),
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => pointerMove(event, context),
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => pointerUp(event, context)
});
