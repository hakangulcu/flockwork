// The buttons that answer a request of a chat (Allow, Deny, those of a question), and those that do something with a chat or
// a task and can change while the user looks (Stop, Restart, Move, Merge …). A double click, a held key, or a press that was
// meant for what stood there before does nothing.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isTold } from '../../shared/request';
import { ALLOW_HOLD_MS, getLastAllowAt, isStray, markAllowAt, mayAllow, standing, type Place, type PressAt, type Stood } from '../allowGuard';
import { Button, type ButtonKind } from './parts';

export interface AllowButtonProps {
  input: unknown; // what the request gets. Where the app was not told, there is no Allow
  requestKey: string; // unique per (chat, request) so "1 of 2" -> "2 of 2" resets the hold
  place?: string | number; // row slot/index when in a list, so a shifted row resets the hold
  small?: boolean;
  disabled?: boolean; // its end was not seen yet
  says?: string; // what it does, where no command is allowed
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

// The last press anywhere: a card, the side or the next request can bring one of these buttons under who pressed something else.
let pressed: PressAt | null = null;
const KEYS = { x: -1000, y: -1000 };
const actionOf = new WeakMap<Element, () => string>();
const note = (target: EventTarget | null, x: number, y: number) => {
  const el = (target as Element | null)?.closest('button, a, [role=button]') ?? null;
  const now = { x, y, at: Date.now(), on: (el && actionOf.get(el)?.()) ?? el };
  pressed = { ...now, stray: isStray(pressed, now) };
};
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => note(e.target, e.clientX, e.clientY), true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' || e.key === ' ') note(e.target, KEYS.x, KEYS.y);
      else if (pressed?.x === KEYS.x) pressed = null; // he went on with Tab or an arrow
    },
    true,
  );
}
// Whether a press on it now would be a stray one.
function shutBy(el: Element, on: string): boolean {
  if (!pressed) return false;
  const { x, y } = pressed;
  const { left, top, right, bottom } = el.getBoundingClientRect();
  const here = x === KEYS.x ? document.activeElement === el : x >= left && x <= right && y >= top && y <= bottom;
  return here && isStray(pressed, { x, y, at: Date.now(), on });
}

export const AllowButton = ({ input, onAllow, says = 'Allow', ...rest }: AllowButtonProps) =>
  isTold(input) && (
    <RequestButton kind="filled" title={rest.disabled ? 'Read it to its end first' : undefined} wait={rest.disabled ? undefined : 'Wait a moment before allowing'} onPress={onAllow} {...rest}>
      {says}
    </RequestButton>
  );

export function RequestButton({ requestKey, place, small, kind, className, title, wait, disabled, on, label, light, onPress, children }: {
  requestKey: string;
  place?: string | number;
  small?: boolean;
  kind?: ButtonKind;
  className?: string;
  title?: string;
  wait?: string; // its title while it does not take a press yet
  disabled?: boolean;
  on?: boolean; // of one that is on or off
  label?: string; // for a screen reader, where several say the same
  light?: true; // it starts nothing and is taken back with a press, so an answer just before it does not hold it up
  onPress(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const stood = useRef<Stood | null>(null);
  const began = useRef<{ key: string; at: number; stray?: boolean } | null>(null);
  const [armed, setArmed] = useState(false);
  const key = `${requestKey} ${place ?? ''}`;
  const now = useRef(key);
  now.current = key;

  const since = () => (stood.current = standing(stood.current, now.current, placeOf(ref.current!), Date.now()))?.since ?? Date.now();
  // It only looks as if it waits: what counts is asked at the press.
  const action = () => `${now.current} ${ref.current!.textContent}`;
  const look = () => setArmed(Date.now() - since() >= ALLOW_HOLD_MS && !shutBy(ref.current!, action()));
  useLayoutEffect(() => {
    actionOf.set(ref.current!, action);
    look();
    return lookedAt(look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = () => {
    since();
    began.current = { key, at: Date.now(), stray: !!pressed?.stray };
    look();
  };
  const check = (detail: number, repeat: boolean) => mayAllow({ shownAt: since(), lastAllowAt: light ? 0 : getLastAllowAt() }, { detail, repeat, key, began: began.current }, Date.now());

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
      aria-pressed={on}
      aria-label={label}
      title={armed ? title : (wait ?? title)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (!e.repeat) begin();
        if (e.repeat || began.current?.stray || !check(0, e.repeat)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerDown={begin}
      onClick={(e) => {
        const takes = !(e.detail && began.current?.stray) && check(e.detail, false); // without detail it was a key, asked above, or neither
        began.current = null;
        if (!takes) {
          e.preventDefault();
          return;
        }
        if (!light) markAllowAt(Date.now());
        onPress();
      }}
    >
      {children}
    </Button>
  );
}
