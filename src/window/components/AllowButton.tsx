// Shared Allow button used everywhere a permission request can be approved.
// Prevents double-clicks, held Enter/Space, or newly-appeared/shifted requests from approving by accident.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ALLOW_HOLD_MS, getLastAllowAt, markAllowAt, mayAllow } from '../allowGuard';
import { Button } from './parts';

export interface AllowButtonProps {
  requestKey: string; // unique per (chat, request) so "1 of 2" -> "2 of 2" resets the hold
  place?: string | number; // row slot/index when in a list, so a shifted row resets the hold
  small?: boolean;
  onAllow(): void;
}

export function AllowButton({ requestKey, place, small, onAllow }: AllowButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(Date.now());
  const prevPos = useRef<{ left: number; top: number } | null>(null);
  const prevKey = useRef(requestKey);
  const prevPlace = useRef(place);
  const [armed, setArmed] = useState(false);
  const [armTick, setArmTick] = useState(0);

  // Reset the hold whenever this button shows a new request, changes slot, or physically moves to a new place.
  useLayoutEffect(() => {
    const el = ref.current;
    const rect = el ? el.getBoundingClientRect() : null;
    const pos = rect && (rect.width || rect.height) ? { left: Math.round(rect.left), top: Math.round(rect.top) } : null;
    const moved =
      !!pos &&
      !!prevPos.current &&
      (Math.abs(pos.left - prevPos.current.left) > 2 || Math.abs(pos.top - prevPos.current.top) > 2);
    const changed = prevKey.current !== requestKey || prevPlace.current !== place;
    if (pos) prevPos.current = pos;
    if (changed || moved) {
      prevKey.current = requestKey;
      prevPlace.current = place;
      shownAt.current = Date.now();
      setArmed(false);
      setArmTick((n) => n + 1);
    }
  });

  // Purely visual cue: the actual synchronous gate lives in mayAllow() at press time.
  useEffect(() => {
    const wait = Math.max(0, ALLOW_HOLD_MS - (Date.now() - shownAt.current));
    const t = setTimeout(() => setArmed(true), wait);
    return () => clearTimeout(t);
  }, [armTick]);

  const check = (detail: number, repeat: boolean) => {
    const now = Date.now();
    return mayAllow({ shownAt: shownAt.current, lastAllowAt: getLastAllowAt() }, { detail, repeat }, now);
  };

  return (
    <Button
      ref={ref}
      type="button"
      kind="filled"
      small={small}
      className={armed ? undefined : 'cooling'}
      aria-disabled={!armed || undefined}
      title={armed ? undefined : 'Wait a moment before allowing'}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (e.repeat || !check(0, e.repeat)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        if (!check(e.detail, false)) {
          e.preventDefault();
          return;
        }
        markAllowAt(Date.now());
        onAllow();
      }}
    >
      Allow
    </Button>
  );
}
