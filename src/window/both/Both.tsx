// One more way to answer a question, below its answers: both get built, and he chooses when he has seen them. The same parts in the
// open chat and on Home. Which row stands there and in which words: words.ts.
import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Id, IsoTime, UserQuestion } from '../../shared/protocol';
import { RequestButton } from '../components/AllowButton';
import { literal } from '../literal';
import { BothDoing } from './acts';
import { keyOf, rowOf, secondsOf, turned, type Asked, type RowSays } from './words';
import './both.css';

const Fork = () => (
  <svg className="b-fork" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M1.5 8H5C8.5 8 7.5 3.5 11 3.5H14.5M5 8C8.5 8 7.5 12.5 11 12.5H14.5" />
  </svg>
);

export interface BothWay {
  row: RowSays | null;
  id: string; // of the chat and its question
  since: IsoTime | null; // of what is being made
  chooses: boolean; // he says which two: the answers are boxes, and the buttons below them are others
  picks: readonly string[];
  turn(label: string): void;
  choose(on: boolean): void;
  go(): void;
}

// card: the question with all its buttons.
export function useBoth(chatId: Id, requestId: string, questions: readonly UserQuestion[], asked: Asked | null, card: RefObject<HTMLElement | null>): BothWay {
  const does = useContext(BothDoing);
  const [picks, setPicks] = useState<readonly string[] | null>(null);
  const [pressed, setPressed] = useState<IsoTime | null>(null);
  const row = asked && rowOf(questions, asked, picks, !!pressed);
  const chooses = row?.is === 'picks';
  const keysTo = useRef<string | null>(null); // what has the keys once it stands there
  useLayoutEffect(() => {
    if (!keysTo.current) return;
    card.current?.querySelector<HTMLElement>(keysTo.current)?.focus({ preventScroll: true });
    keysTo.current = null;
  });
  const choose = (on: boolean) => {
    keysTo.current = on ? '.b-tick' : '.b-row';
    setPicks(on ? [] : null);
  };
  const go = () => {
    if (!row?.two || pressed) return;
    const [here, there] = row.two;
    // The keys go to the question itself, not to one of its answers.
    if (card.current) {
      card.current.tabIndex = -1;
      card.current.focus({ preventScroll: true });
    }
    setPressed(new Date().toISOString());
    setPicks(null);
    void does.go({ chatId, requestId, here, there }, () => !!card.current?.checkVisibility({ visibilityProperty: true })).finally(() => setPressed(null));
  };
  // Esc takes back that he chooses, before it shuts what is open. Also when a press beside the answers took the keys away.
  const back = useRef(choose);
  back.current = choose;
  useEffect(() => {
    if (!chooses) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !card.current || card.current.closest('[inert]') || document.querySelector('dialog[open]')) return;
      if (e.target !== document.body && !card.current.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      back.current(false);
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [chooses, card]);
  return {
    row,
    id: `${chatId}:${requestId}`,
    since: asked?.both?.making?.since ?? pressed,
    chooses,
    picks: picks ?? [],
    turn: (label) => setPicks((x) => turned(x ?? [], label)),
    choose,
    go,
  };
}

function Seconds({ since }: { since: IsoTime }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <time aria-hidden="true">{secondsOf(since, now)}</time>;
}

// Always as high as it is: a title and what it does below it. A press that belongs to one state never counts in the next one.
export function BothRow({ way }: { way: BothWay }) {
  const { row, id, since } = way;
  if (!row) return null;
  const inside = (
    <>
      <Fork />
      <span>
        <b className="literal" title={row.whole}>
          {row.title}
        </b>
        <small className="literal">
          {row.bad && <em>{row.bad} </em>}
          {row.line}
        </small>
        {row.cost && <small>{row.cost}</small>}
      </span>
    </>
  );
  const button = row.is === 'ask' || row.is === 'failed' || row.is === 'off' || row.is === 'soon';
  return (
    <div className="b-both" role="status" data-is={row.is} data-many={(row.is === 'ask' && row.press === 'choose') || undefined}>
      {button ? (
        <RequestButton className="b-row" requestKey={`${id}:both:${keyOf(row)}`} disabled={!row.press} onPress={() => (row.press === 'choose' ? way.choose(true) : way.go())}>
          {inside}
        </RequestButton>
      ) : (
        <div className="b-row">
          {inside}
          {row.is === 'making' && since && <Seconds since={since} />}
        </div>
      )}
    </div>
  );
}

// While he chooses the two: the answers stay where they are, with a box in the place of the number, and a press is no answer.
export function Ticks({ way, options, className = '' }: { way: BothWay; options: UserQuestion['options']; className?: string }) {
  return options.map((o) => {
    const on = way.picks.includes(o.label);
    return (
      <RequestButton key={o.label} light className={`b-tick ${className}`} requestKey={`${way.id}:tick:${o.label}`} on={on} disabled={!on && way.picks.length > 1} onPress={() => way.turn(o.label)}>
        <i className="b-box">
          {on && (
            <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M1.5 6.5L5 10L11 2.5" />
            </svg>
          )}
        </i>
        <span className="literal">
          {literal(o.label)}
          {o.description && <small>{literal(o.description)}</small>}
        </span>
      </RequestButton>
    );
  });
}

// And in the place of Skip.
export function BothActs({ way }: { way: BothWay }) {
  return (
    <>
      <RequestButton requestKey={`${way.id}:both:cancel`} onPress={() => way.choose(false)}>
        Cancel
      </RequestButton>
      <RequestButton requestKey={`${way.id}:both:build:${way.row && keyOf(way.row)}`} kind="filled" disabled={!way.row?.press} onPress={way.go}>
        Build both
      </RequestButton>
    </>
  );
}
