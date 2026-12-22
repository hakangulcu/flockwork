// What a chat asks to do, on the last line of its area, and the user's answer. Allow works only for what can be read whole:
// it stands on the line when all of the request does, else at the end of the box that "See what" opens over the map.
// Pointing at the line shows that box too.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as Press, type ReactNode } from 'react';
import { AllowButton, RequestButton } from '../components/AllowButton';
import { Actions, Button } from '../components/parts';
import { useCut } from '../components/useCut';
import { ToolInput } from '../components/writePreview';
import { literal, textIsAll } from '../literal';
import { inputText, shortPath, wantsTo, writePreview, type Pending } from '../model';
import { Acts } from './LastLine';

const HIGH = 400; // the box, if there is room

export function Asks({ id, p, of, name, onMore, onAnswer }: { id: string; p: Pending; of: number; name: string | null; onMore(e: Press): void; onAnswer(allow: boolean): void }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const all = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => all.current?.contains(e.target as Node) || setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', off);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', off);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
  const said = inputText(p.input);
  const path = textIsAll(p.tool) ? null : (writePreview(p.tool, p.input)?.path ?? (/^\S*\/\S*$/.test(said) ? said : null));
  const text = literal(path ? shortPath(path) : said);
  const [line, cut] = useCut<HTMLElement>(text);
  const whole = textIsAll(p.tool) && !cut && !text.includes('\n'); // there is one line for it
  const key = `${id}:${p.requestId}`;
  const allow = <AllowButton key="allow" requestKey={key} onAllow={() => onAnswer(true)} />;
  const deny = (
    <RequestButton key="deny" requestKey={key} onPress={() => onAnswer(false)}>
      Deny
    </RequestButton>
  );
  const see = (
    <Button key="see" kind="filled" aria-expanded={open} title="All that it asks for, and Allow or Deny" onClick={() => setOpen(!open)}>
      See what
    </Button>
  );
  return (
    <div className="asks" ref={all}>
      <Acts buttons={[whole ? allow : see, deny]} name={name} onMore={onMore}>
        <button type="button" className="request" aria-expanded={open || over} title={open ? undefined : 'Click to keep it open'} onClick={() => setOpen(!open)} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)}>
          {of > 1 && <span>1 of {of}</span>}
          <code ref={line} className={[path && 'path', !whole && 'cut'].filter(Boolean).join(' ')}>
            {path ? <bdi>{text}</bdi> : text}
          </code>
        </button>
      </Acts>
      {(open || over) && (
        <AllOfIt p={p} of={of}>
          {open && !whole && (
            <Actions>
              {allow}
              {deny}
            </Actions>
          )}
        </AllOfIt>
      )}
    </div>
  );
}

// Above the line, or below it where there is more room; what does not fit there scrolls, never outside the map.
function AllOfIt({ p, of, children }: { p: Pending; of: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ below: boolean; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const map = ref.current!.closest('.map')!.getBoundingClientRect();
    const line = ref.current!.closest('footer')!;
    const r = line.getBoundingClientRect();
    const scale = r.height / line.offsetHeight;
    const [up, down] = [(r.top - map.top) / scale - 12, (map.bottom - r.bottom) / scale - 12];
    const below = up < Math.min(ref.current!.scrollHeight, HIGH) && down > up;
    setAt({ below, maxHeight: Math.min(HIGH, below ? down : up) });
  }, []);
  return (
    <div className={'ask-pop' + (at?.below ? ' below' : '')} ref={ref} role="region" aria-label="All that it asks for" style={{ maxHeight: at?.maxHeight }}>
      <p>
        Wants to {wantsTo(p.tool)}
        {of > 1 ? ` (1 of ${of})` : ''}
      </p>
      <ToolInput tool={p.tool} input={p.input} />
      {children}
    </div>
  );
}
