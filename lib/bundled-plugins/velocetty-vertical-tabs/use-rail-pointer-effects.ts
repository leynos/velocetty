/** @file Escape, blur and edge-scroll effects for an active rail drag. */
import {useEffect} from 'react';
import type {RefObject} from 'react';
import {scrollRailAtPointer} from './rail-geometry';
import type {Point} from './rail-geometry';
import type {Candidate} from './rail-pointer-events';
import type {RailDrag} from './use-rail-pointer';

type EffectContext = {
  candidateRef: RefObject<Candidate | null>;
  railRef: RefObject<HTMLElement | null>;
  rowsRef: RefObject<HTMLUListElement | null>;
  pointerRef: RefObject<Point>;
  drag: RailDrag | null;
  cancel: () => void;
  updateTarget: (point: Point) => void;
};

export function useRailPointerEffects(context: EffectContext) {
  const {candidateRef, railRef, rowsRef, pointerRef, drag, cancel, updateTarget} = context;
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
  }, [candidateRef, cancel]);

  useEffect(() => {
    if (!drag) return;
    let frame = 0;
    const tick = () => {
      if (scrollRailAtPointer(railRef.current, rowsRef.current, pointerRef.current)) updateTarget(pointerRef.current);
      frame = globalThis.window.requestAnimationFrame(tick);
    };
    frame = globalThis.window.requestAnimationFrame(tick);
    return () => globalThis.window.cancelAnimationFrame(frame);
  }, [drag, railRef, rowsRef, pointerRef, updateTarget]);
}
