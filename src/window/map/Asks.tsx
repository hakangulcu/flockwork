// What a chat asks to do, on its card, and the user's answer. Allow works only for what can be read whole: it stands on the
// card when all of the request does, else, once it was read, at the end of the box that "See what" opens over the map. Pointing at the request
// shows that box too.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as Press, type ReactNode } from 'react';
import { isTold } from '../../shared/request';
import { AllowButton, RequestButton } from '../components/AllowButton';
import { Actions, Button } from '../components/parts';
import { useCut } from '../components/useCut';
import { AllowRead, WholeRequest, askedText, useRead, type Reading } from '../components/WholeRequest';
import { useEscape } from '../escape';
import { textIsAll } from '../literal';
import { answersTo, saysMore, wantsTo, type Pending } from '../model';
import { readWith, type ReadWith } from '../requestAbout';
import { Acts } from './Wants';
import { requestOf } from './card';

const HIGH = 400; // the box, if there is room

export function Asks({ id, cwd, p, of, onMore, onAnswer }: { id: string; cwd: string; p: Pending; of: number; onMore(e: Press): void; onAnswer(allow: boolean): void }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const all = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => all.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  useEscape(open, all, () => setOpen(false));
  const { path, text } = requestOf(p);
  const [box, cut] = useCut<HTMLElement>(text);
  const whole = !isTold(p.input) || (textIsAll(p.tool, p.input) && !saysMore(p, cwd) && !cut);
  const key = `${id}:${p.requestId}`;
  const asked = { tool: p.tool, input: p.input, about: readWith(cwd, p) };
  const reading = useRead(open || over ? asked : null);
  const deny = (
    <RequestButton small key="deny" requestKey={key} onPress={() => onAnswer(false)}>
      {answersTo(p.tool).no}
    </RequestButton>
  );
  const see = (
    <Button small key="see" kind="filled" aria-expanded={open} title="All that it asks for, and Allow or Deny" onClick={() => setOpen(!open)}>
      See what
    </Button>
  );
  return (
    <div className="asks" ref={all}>
      <button type="button" className="request" aria-expanded={open || over} title={open ? undefined : 'Click to see all that it asks for'} onClick={() => setOpen(!open)} onMouseEnter={() => setOver(!whole)} onMouseLeave={() => setOver(false)}>
        <code ref={box} className={path ? 'path' : undefined}>
          {path ? <bdi>{text}</bdi> : text}
        </code>
      </button>
      <Acts buttons={[whole ? <AllowButton input={p.input} small key="allow" says={answersTo(p.tool).yes} requestKey={`${key} ${askedText(asked)}`} onAllow={() => onAnswer(true)} /> : see, deny]} onMore={onMore}>
        {of > 1 && <span className="none">1 of {of}</span>}
      </Acts>
      {(open || over) && (
        <AllOfIt p={p} about={asked.about} of={of} reading={reading}>
          {open && !whole && (
            <Actions>
              <AllowRead small reading={reading} tool={p.tool} input={p.input} requestKey={key} onAllow={() => onAnswer(true)} />
              {deny}
            </Actions>
          )}
        </AllOfIt>
      )}
    </div>
  );
}

// Above the request, or below it where there is more room, and never outside the map; what does not fit there scrolls.
function AllOfIt({ p, about, of, reading, children }: { p: Pending; about: ReadWith; of: number; reading: Reading; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ below: boolean; maxHeight: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const map = ref.current!.closest('.map')!.getBoundingClientRect();
    const box = ref.current!.closest<HTMLElement>('.asks')!;
    const r = box.getBoundingClientRect();
    const scale = r.height / box.offsetHeight;
    const [up, down] = [(r.top - map.top) / scale - 12, (map.bottom - r.bottom) / scale - 12];
    const below = up < Math.min(ref.current!.scrollHeight, HIGH) && down > up;
    const right = (map.right - r.left) / scale - 12 - ref.current!.offsetWidth;
    setAt({ below, maxHeight: Math.min(HIGH, below ? down : up), left: Math.max((map.left - r.left) / scale + 12, Math.min(0, right)) });
  }, []);
  return (
    <div className={'ask-pop' + (at?.below ? ' below' : '')} ref={ref} role="region" aria-label="All that it asks for" style={at ? { maxHeight: at.maxHeight, left: at.left } : undefined}>
      <p>
        Wants to {wantsTo(p.tool)}
        {of > 1 ? ` (1 of ${of})` : ''}
      </p>
      <WholeRequest className="ask-read" reading={reading} tool={p.tool} input={p.input} about={about} />
      {children}
    </div>
  );
}
