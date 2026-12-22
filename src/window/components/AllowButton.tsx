// The buttons that answer a request of a chat (Allow, Deny, those of a question), and those that do something with a chat or
// a task and can change while the user looks (Stop, Restart, Move, Merge …). A double click, a held key, or a press that was
// meant for what stood there before does nothing.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ALLOW_HOLD_MS, getLastAllowAt, markAllowAt, mayAllow } from '../allowGuard';
import { Button, type ButtonKind } from './parts';

export interface AllowButtonProps {
  requestKey: string; // unique per (chat, request) so "1 of 2" -> "2 of 2" resets the hold
  place?: string | number; // row slot/index when in a list, so a shifted row resets the hold
  small?: boolean;
  disabled?: boolean; // its end was not seen yet
  onAllow(): void;
}

export const AllowButton = ({ onAllow, ...rest }: AllowButtonProps) => (
  <RequestButton kind="filled" title={rest.disabled ? 'Read it to its end first' : undefined} wait={rest.disabled ? undefined : 'Wait a moment before allowing'} onPress={onAllow} {...rest}>
    Allow
  </RequestButton>
);

export function RequestButton({ requestKey, place, small, kind, title, wait, disabled, onPress, children }: {
  requestKey: string;
  place?: string | number;
  small?: boolean;
  kind?: ButtonKind;
  title?: string;
  wait?: string; // its title while it does not take a press yet
  disabled?: boolean;
  onPress(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(Date.now());
  const prevPos = useRef<{ left: number; top: number } | null>(null);
  const prevKey = useRef(requestKey);
  const prevPlace = useRef(place);
  const began = useRef<{ key: string; at: number } | null>(null);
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

  // And whenever it comes back: Home and the map stay as they are behind each other, so nothing is drawn again then.
  useEffect(() => {
    const el = ref.current!;
    let hidden = false;
    const ro = new ResizeObserver(() => {
      if (hidden && el.offsetWidth) {
        shownAt.current = Date.now();
        setArmed(false);
        setArmTick((n) => n + 1);
      }
      hidden = !el.offsetWidth;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Purely visual cue: the actual synchronous gate lives in mayAllow() at press time.
  useEffect(() => {
    const wait = Math.max(0, ALLOW_HOLD_MS - (Date.now() - shownAt.current));
    const t = setTimeout(() => setArmed(true), wait);
    return () => clearTimeout(t);
  }, [armTick]);

  const key = `${requestKey} ${place ?? ''}`;
  const begin = () => void (began.current = { key, at: Date.now() });
  const check = (detail: number, repeat: boolean) =>
    mayAllow({ shownAt: shownAt.current, lastAllowAt: getLastAllowAt() }, { detail, repeat, key, began: began.current }, Date.now());

  return (
    <Button
      ref={ref}
      type="button"
      kind={kind}
      small={small}
      disabled={disabled}
      className={armed ? undefined : 'cooling'}
      aria-disabled={!armed || undefined}
      title={armed ? title : (wait ?? title)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (!e.repeat) begin();
        if (e.repeat || !check(0, e.repeat)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerDown={begin}
      onClick={(e) => {
        const takes = check(e.detail, false);
        began.current = null;
        if (!takes) {
          e.preventDefault();
          return;
        }
        markAllowAt(Date.now());
        onPress();
      }}
    >
      {children}
    </Button>
  );
}
