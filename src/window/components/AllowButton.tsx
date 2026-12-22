// The buttons that answer a request of a chat (Allow, Deny, those of a question), and those that do something with a chat or
// a task and can change while the user looks (Stop, Restart, Move, Merge …). A double click, a held key, or a press that was
// meant for what stood there before does nothing.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ALLOW_HOLD_MS, getLastAllowAt, markAllowAt, mayAllow, standing, type Place, type Stood } from '../allowGuard';
import { Button, type ButtonKind } from './parts';

export interface AllowButtonProps {
  requestKey: string; // unique per (chat, request) so "1 of 2" -> "2 of 2" resets the hold
  place?: string | number; // row slot/index when in a list, so a shifted row resets the hold
  small?: boolean;
  disabled?: boolean; // its end was not seen yet
  onAllow(): void;
}

// Where it stands on the screen, or null while nobody can see it. Asked first whether it shows: to measure what is hidden would
// lay out all that is hidden with it.
function placeOf(el: Element): Place | null {
  if (!el.checkVisibility({ visibilityProperty: true })) return null;
  const { left, top, right, bottom } = el.getBoundingClientRect();
  if (bottom <= 0 || top >= innerHeight || right <= 0 || left >= innerWidth) return null; // beside the window: the map does not follow the keyboard
  return [left * devicePixelRatio, top * devicePixelRatio, right * devicePixelRatio, bottom * devicePixelRatio];
}

// A card, its area, the whole map or a list can move one of these buttons, and none of them tells it. So all that are there
// are looked at all the time, not only at the press: when one came to rest is what counts, and no press is needed to find out.
const EVERY = 50; // ms
const all = new Set<() => void>();
let ticks: ReturnType<typeof setInterval> | undefined;
export function lookedAt(look: () => void): () => void {
  all.add(look);
  ticks ??= setInterval(() => all.forEach((f) => f()), EVERY);
  return () => {
    all.delete(look);
    if (all.size) return;
    clearInterval(ticks);
    ticks = undefined;
  };
}

export const AllowButton = ({ onAllow, ...rest }: AllowButtonProps) => (
  <RequestButton kind="filled" title={rest.disabled ? 'Read it to its end first' : undefined} wait={rest.disabled ? undefined : 'Wait a moment before allowing'} onPress={onAllow} {...rest}>
    Allow
  </RequestButton>
);

export function RequestButton({ requestKey, place, small, kind, className, title, wait, disabled, onPress, children }: {
  requestKey: string;
  place?: string | number;
  small?: boolean;
  kind?: ButtonKind;
  className?: string;
  title?: string;
  wait?: string; // its title while it does not take a press yet
  disabled?: boolean;
  onPress(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const stood = useRef<Stood | null>(null);
  const began = useRef<{ key: string; at: number } | null>(null);
  const [armed, setArmed] = useState(false);
  const key = `${requestKey} ${place ?? ''}`;
  const now = useRef(key);
  now.current = key;

  const since = () => (stood.current = standing(stood.current, now.current, placeOf(ref.current!), Date.now()))?.since ?? Date.now();
  // It only looks as if it waits: what counts is asked at the press.
  useLayoutEffect(() => {
    const look = () => setArmed(Date.now() - since() >= ALLOW_HOLD_MS);
    look();
    return lookedAt(look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = () => {
    since();
    began.current = { key, at: Date.now() };
  };
  const check = (detail: number, repeat: boolean) => mayAllow({ shownAt: since(), lastAllowAt: getLastAllowAt() }, { detail, repeat, key, began: began.current }, Date.now());

  return (
    <Button
      ref={ref}
      type="button"
      data-acts=""
      kind={kind}
      small={small}
      disabled={disabled}
      className={[className, !armed && 'cooling'].filter(Boolean).join(' ') || undefined}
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
