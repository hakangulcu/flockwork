// Whether he looks at a page. One that stays open keeps its order while he does, and opens anew after half an hour in which nobody
// looked at it: the map of a project, and All projects. He looks while it is in front, the window shows, and he moves the pointer,
// presses a key or turns the wheel anywhere in the window: who writes at the side for long looks at the page beside it.
import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

export const LONG = 30 * 60_000;
const TOUCHES = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'input'] as const;

// What stands in the window: 'home', 'all' or a project. null: something covers it. Without an app around it a page is in front.
export const InFront = createContext<string | null | undefined>(undefined);
export const useInFront = (page: string): boolean => {
  const front = useContext(InFront);
  return front === undefined || front === page;
};

export interface Looked {
  at: number;
}
export const isLong = (looked: Looked): boolean => Date.now() - looked.at >= LONG;
// Asked while it stands in front. busy: nothing may change its place now, and the half hour begins again when that is over.
export function isLate(looked: Looked, busy: boolean): boolean {
  if (busy) looked.at = Date.now();
  return !busy && isLong(looked);
}

// back: it came into sight again after so long. Asked before its first frame, and before a press there counts as a look.
export function useLooks(looked: Looked, shows: boolean, back: () => void): void {
  const latest = useRef(back);
  latest.current = back;
  useLayoutEffect(() => {
    if (!shows) return;
    const looks = () => void (looked.at = Date.now());
    const comes = () => {
      if (document.visibilityState === 'hidden') return;
      if (isLong(looked)) latest.current();
      looks();
    };
    comes();
    const seen = () => flushSync(comes);
    document.addEventListener('visibilitychange', seen);
    for (const touch of TOUCHES) addEventListener(touch, looks, { capture: true, passive: true });
    return () => {
      document.removeEventListener('visibilitychange', seen);
      for (const touch of TOUCHES) removeEventListener(touch, looks, { capture: true });
    };
  }, [looked, shows]);
}
