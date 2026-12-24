// The home screen: what needs the user and what is at work; beside it what happened since they last looked and what is left of
// the limits. home.ts works out what there is; here it is drawn. Each part is drawn again only when its own data changed, and
// nothing that arrives moves what the user points at.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { OWN_REQUESTS, type Id, type Project } from '../../shared/protocol';
import { isTold } from '../../shared/request';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { useSession } from '../state/session';
import { MOST_NEEDS, counted, foldedText, holdRows, homeOf, inWords, mergeAsks, placeCards, readyText, share, type FoundFolder, type HomeState, type Left, type Merges, type NeedCard, type ReadyTask, type SinceRow, type Slots, type WorkRow } from '../home';
import { ALLOW_HOLD_MS } from '../allowGuard';
import { IN_CLAUDE_APP, Model, STILL_READING, answersTo, clock, shortPath } from '../model';
import { aboutIt } from '../requestAbout';
import { AllowButton, RequestButton } from './AllowButton';
import { QuestionCard } from './chat';
import { Icon } from './icons';
import { AccountIcon, Actions, Area, Button, Card, Empty, Sign, Word } from './parts';
import { TrailButton } from './TrailButton';
import type { TrustAsk } from '../trust';
import { useCut } from './useCut';
import { AllowRead, WholeRequest, askedText, useRead } from './WholeRequest';
import './home.css';

export type HomeAct =
  | { do: 'chat'; chatId: Id }
  | { do: 'task'; taskId: Id; projectId: Id }
  | { do: 'allow' | 'deny'; chatId: Id; requestId: string }
  | { do: 'answer'; chatId: Id; requestId: string; answers: Record<string, string> | null }
  | { do: 'trust'; ask: TrustAsk }
  | { do: 'stop' | 'restart'; chatId: Id; name: string }
  | { do: 'move'; chatId: Id; accountId: Id; to: string; name: string }
  | { do: 'start_task' | 'dismiss_task'; taskId: Id } // a suggested one
  | { do: 'project'; project: Project } // make it one of the user's own
  | { do: 'new_chat' | 'guide' | 'guide_off' | 'setup' | 'night_off' };
type Act = (a: HomeAct) => void;

let lastItem = ''; // where the user went from here: back on it when they return
const leaveFrom = (el: Element | null) => {
  lastItem = el?.closest<HTMLElement>('[data-item]')?.dataset.item ?? '';
};

const NARROW = 900; // below this the second column stands under the first

export function Home({ model, conn, since, noAccount, onAct, onMerges, children }: {
  model: Model;
  conn: Connection;
  since: string; // when the user last looked
  noAccount: string | null; // why no account can run a chat
  onAct: Act;
  onMerges(known: Merges): void; // what git said, for the map too
  children?: ReactNode; // what lies over it: messages of the app
}) {
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), !model.offline, since);
  useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
  const last = useRef<HomeState | null>(null);
  const h = useMemo(() => (last.current = share(last.current as HomeState, homeOf(model, merges, since))), [model, merges, since]);
  const latest = useRef(onAct);
  latest.current = onAct;
  const act = useCallback<Act>((a) => {
    if (a.do === 'chat' || a.do === 'task') leaveFrom(document.activeElement);
    latest.current(a);
  }, []);

  const strays = useStrays();
  const [narrow, setNarrow] = useState(innerWidth < NARROW);
  const box = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < NARROW));
    ro.observe(el);
    const item = lastItem && el.querySelector<HTMLElement>(`[data-item="${CSS.escape(lastItem)}"]`);
    lastItem = '';
    if (item) (item.matches('button,[tabindex]') ? item : item.querySelector<HTMLElement>('button'))?.focus();
    return () => ro.disconnect();
  }, []);

  return (
    <div className="hm-box">
      <main
        className="hm"
        aria-label="Home"
        ref={box}
        onKeyDown={arrows}
        onClickCapture={(e) => {
          if (strays(e)) e.stopPropagation();
          else if ((e.target as Element).closest('.trail-go')) leaveFrom(e.target as Element);
        }}
      >
        <div className={narrow ? 'hm-in narrow' : 'hm-in'}>
          {h.folders && !model.offline ? (
            <FirstStart folders={h.folders} model={model} noAccount={noAccount} act={act} />
          ) : (
            <Work h={h} narrow={narrow} since={since} offline={model.offline} reads={!!model.app.readsOpenChats} noAccount={noAccount} act={act} />
          )}
        </div>
      </main>
      {children}
    </div>
  );
}

// A press can bring something else under the pointer: "Show all" the next lines, "Less" the ones below. A second press at the
// same place is not meant for that, until the pointer moved or a moment went by.
function useStrays() {
  const last = useRef<{ on: Element; x: number; y: number; at: number } | null>(null);
  return useCallback((e: MouseEvent<HTMLElement>): boolean => {
    const on = (e.target as Element).closest('button');
    if (!on || !e.detail) return false; // a key goes where the focus is
    const { clientX: x, clientY: y } = e;
    const was = last.current;
    if (was && was.on !== on && Date.now() - was.at < ALLOW_HOLD_MS && Math.hypot(x - was.x, y - was.y) < 8) return true;
    last.current = { on, x, y, at: Date.now() };
    return false;
  }, []);
}

// The arrow keys go through the cards and lines: to the next and the one before, whatever group they are in.
function arrows(e: React.KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  const from = e.target as HTMLElement;
  if (!by || e.defaultPrevented || e.metaKey || e.altKey || from.closest('input,textarea,select')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-item]')].map((x) => (x.matches('button,[tabindex]') ? x : (x.querySelector<HTMLElement>('.ui-row-main') ?? x)));
  const at = all.findIndex((x) => x === from || x.contains(from) || x.parentElement === from.closest('.ui-row'));
  const next = all[at < 0 ? (by > 0 ? 0 : -1) : at + by];
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

// Whether the user points at a part of Home, or the keyboard is in it: until they leave, nothing in it moves, also while they
// are in another app and the pointer still rests here. A plain click leaves the focus on a button, which holds nothing.
function useHold() {
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [keys, setKeys] = useState(false);
  const look = useCallback(() => setKeys(!!box.current?.contains(document.activeElement) && !!document.activeElement?.matches('input,textarea,select,:focus-visible')), []);
  return {
    held: over || keys,
    look,
    on: { ref: box, onMouseMove: () => setOver(true), onMouseLeave: () => setOver(false), onFocus: look, onBlur: () => requestAnimationFrame(look) },
  };
}

// What a list showed before, for holdRows and placeCards.
function useWas<T>(now: (was: T | null) => T): T {
  const was = useRef<T | null>(null);
  const next = now(was.current);
  useLayoutEffect(() => {
    was.current = next;
  });
  return next;
}

function Work({ h, narrow, since, offline, reads, noAccount, act }: { h: HomeState; narrow: boolean; since: string; offline: boolean; reads: boolean; noAccount: string | null; act: Act }) {
  const main = useHold();
  const side = useHold();
  const held = main.held || (narrow && side.held); // one under the other, the first column moves the second
  const [all, setAll] = useSession('home:all', false);
  const ids = h.needs.map((c) => c.id);
  const place = useWas<Slots>((was) => placeCards(was ?? NO_SLOTS, ids, MOST_NEEDS, all, held && !!was));
  useEffect(() => {
    if (!h.needs.length) setAll(false);
  }, [h.needs.length, setAll]);
  const waits = place.folded ? 0 : place.rest.filter(Boolean).length;
  const nothing = useWas<boolean>((was) => (held && was !== null ? was : !h.open && !h.needs.length));
  // The words under the title can take another line: not while something below them is held.
  const head = useRef<HTMLElement>(null);
  const height = useRef<number | undefined>(undefined);
  const fixed = held || side.held;
  useLayoutEffect(() => {
    if (!fixed) height.current = head.current?.offsetHeight;
  });
  return (
    <>
      <header className="hm-title" ref={head} title={fixed ? h.line : undefined} style={fixed ? { height: height.current, overflow: 'hidden' } : undefined}>
        <h1>
          {h.title}
          {waits > 0 && (
            <Button title="It shows once the pointer leaves the list" onClick={() => (document.activeElement as HTMLElement | null)?.blur()}>
              Show {waits === 1 ? 'the new one' : `the ${waits} new ones`}
            </Button>
          )}
        </h1>
        {h.line && <p>{h.line}</p>}
      </header>
      <div className="hm-col" {...main.on}>
        <Needs cards={h.needs} place={place} all={all} onAll={setAll} box={main.on.ref} look={main.look} act={act} />
        {nothing && !offline && !reads ? (
          <Empty
            title="Nothing is open here"
            actions={
              <>
                {noAccount && (
                  <Button kind="filled" onClick={() => act({ do: 'setup' })}>
                    Open Settings
                  </Button>
                )}
                <Button kind={noAccount ? 'text' : 'filled'} onClick={() => act({ do: 'new_chat' })}>
                  New chat
                </Button>
              </>
            }
          >
            {noAccount ?? 'Start a chat here, or in a terminal: it shows here by itself.'}
          </Empty>
        ) : (
          <AtWork rows={h.work} quiet={h.quiet} needs={h.needs} since={h.since} offline={offline} reads={reads} held={held} act={act} />
        )}
      </div>
      <div className="hm-col" {...side.on}>
        {h.since.length > 0 && <Since rows={h.since} since={since} held={side.held} act={act} />}
        <Ready ready={h.ready} since={h.since} act={act} />
        {h.left.length > 0 && <WhatIsLeft left={h.left} />}
      </div>
    </>
  );
}
const NO_SLOTS: Slots = { slots: [], rest: [], folded: false, all: false };

/* ---------- needs you ---------- */

const Needs = memo(function Needs({ cards, place, all, onAll, box, look, act }: { cards: NeedCard[]; place: Slots; all: boolean; onAll(all: boolean): void; box: RefObject<HTMLElement | null>; look(): void; act: Act }) {
  const [wide, setWide] = useState<Id | null>(null); // the line that shows a whole question or command
  const tall = useRef<{ place: number; height: number } | null>(null); // its height: its place keeps that when it goes
  // The line with the focus is gone: go on at the next one, not at the top of the window.
  const focused = useRef(-1);
  useLayoutEffect(() => {
    look();
    if (focused.current < 0 || (document.activeElement && document.activeElement !== document.body)) return;
    const next = [...(box.current?.querySelectorAll<HTMLElement>('article') ?? [])];
    next[Math.min(focused.current, next.length - 1)]?.focus();
    focused.current = -1;
  }, [cards, box, look]);

  if (!place.slots.length) return null;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const rest = place.rest.flatMap((id) => (id && byId.get(id)) || []);
  return (
    <section
      className="ui-area hm-needs"
      aria-label="Needs you"
      onFocus={(e) => {
        focused.current = [...e.currentTarget.querySelectorAll('article')].findIndex((x) => x.contains(e.target));
      }}
      onBlur={(e) => {
        if (e.relatedTarget) focused.current = -1;
      }}
    >
      {place.slots.map((id, i) => {
        const card = id && byId.get(id);
        return card ? <Need key={card.id} card={card} place={i} wide={wide === card.id} tall={tall} onWide={setWide} act={act} /> : <div key={`gone-${i}`} className="hm-need" aria-hidden="true" style={tall.current?.place === i ? { height: tall.current.height } : undefined} />;
      })}
      {(place.folded || (all && cards.length > MOST_NEEDS + 1)) && (
        <div className="hm-quiet">
          <span title={rest.map((c) => `${c.name}: ${c.word}`).join('\n')}>{place.folded && rest.length > 0 && foldedText(rest)}</span>
          {(all || rest.length > 0) && (
            <Button aria-expanded={all} onClick={() => onAll(!all)}>
              {all ? 'Show fewer' : 'Show all'}
            </Button>
          )}
        </div>
      )}
    </section>
  );
});

const Need = memo(function Need({ card: c, place, wide, tall, onWide, act }: { card: NeedCard; place: number; wide: boolean; tall: RefObject<{ place: number; height: number } | null>; onWide(id: Id | null): void; act: Act }) {
  const open = () => act({ do: 'chat', chatId: c.id });
  const line = useRef<HTMLElement>(null);
  const widen = (on: boolean) => {
    line.current?.focus({ preventScroll: true }); // the button that was pressed goes: Escape still finds the line
    onWide(on ? c.id : null);
  };
  useLayoutEffect(() => {
    if (!wide) {
      if (tall.current?.place === place) tall.current = null;
      return;
    }
    const el = line.current!;
    const ro = new ResizeObserver(() => (tall.current = { place, height: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [wide, place, tall]);
  const p = c.pending;
  // Allow only for what can be read: all of it stands on this line, or the user opened it.
  const [text, cut] = useCut<HTMLElement>(c.text);
  const answers = p && ((p.short && !cut) || wide || !isTold(p.input));
  const asked = p && { tool: p.tool, input: p.input, about: aboutIt(p) };
  const reading = useRead(wide ? asked : null);
  const key = p && `${c.id}:${p.requestId}`;
  const does = (what: string, label: string, title: string | undefined, a: HomeAct) => (
    <span className="hm-act">
      <RequestButton requestKey={`${c.id}:${what}`} place={place} kind={what === 'stop' ? 'text' : 'filled'} title={title} onPress={() => act(a)}>
        {label}
      </RequestButton>
    </span>
  );
  const buttons = (
    <Actions>
      {answers && (
        <>
          {wide ? (
            <AllowRead reading={reading} tool={p.tool} input={p.input} requestKey={`${key} ${place}`} onAllow={() => act({ do: 'allow', chatId: c.id, requestId: p.requestId })} />
          ) : (
            <AllowButton input={p.input} says={answersTo(p.tool).yes} requestKey={`${key} ${askedText(asked!)}`} place={place} onAllow={() => act({ do: 'allow', chatId: c.id, requestId: p.requestId })} />
          )}
          <RequestButton requestKey={key!} place={place} onPress={() => act({ do: 'deny', chatId: c.id, requestId: p.requestId })}>
            {answersTo(p.tool).no}
          </RequestButton>
        </>
      )}
      {(c.ask || p) && !answers && !wide && (
        <Button aria-expanded={false} title={p ? 'All that it asks for, and Allow or Deny' : undefined} onClick={() => widen(true)}>
          {p ? 'See what' : 'Answer'}
        </Button>
      )}
      {wide && <Button onClick={() => widen(false)}>Less</Button>}
      {(wide || !(c.ask || p)) && <Button onClick={open}>{c.open}</Button>}
      {/* What does something comes last and is always as wide: "Look" stays where it is when a stuck chat crashes. */}
      {c.can === 'stop' && does('stop', 'Stop', 'Ends its turn and stops it. It goes on when you write to it.', { do: 'stop', chatId: c.id, name: c.name })}
      {c.can === 'restart' && does('restart', 'Restart', 'Starts its CLI again. The chat keeps what it knew.', { do: 'restart', chatId: c.id, name: c.name })}
      {c.move && does(`move:${c.move.id}`, `Move to ${c.move.name}`, undefined, { do: 'move', chatId: c.id, accountId: c.move.id, to: c.move.name, name: c.name })}
    </Actions>
  );
  return (
    <article
      ref={line}
      className={wide ? 'hm-need hm-wide' : 'hm-need'}
      tabIndex={0}
      data-item={c.id}
      aria-label={`${c.name}: ${c.word}`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) open();
        if (e.key === 'Escape' && wide) {
          e.stopPropagation(); // back to the short line only
          onWide(null);
        }
      }}
    >
      <Sign is={c.shape} title={c.word} />
      <AccountIcon account={c.account} tile />
      <div>
        <button type="button" className="hm-name" tabIndex={-1} title={`${c.name}\n${c.word}: ${c.text}`} onClick={open}>
          <b>{c.name}</b>
          <small>{[c.where, c.waits].filter(Boolean).join('. ')}</small>
        </button>
        <div className="hm-why">
          <Word is={c.shape}>{(wide && c.head) || c.word}</Word>
          {!wide && (
            <div className={p ? (OWN_REQUESTS.includes(p.tool) ? 'literal' : 'literal hm-code') : undefined} ref={text as (el: HTMLDivElement | null) => void}>
              {c.text}
            </div>
          )}
        </div>
      </div>
      {!wide && buttons}
      {wide && (
        <div className="hm-all">
          {c.ask ? (
            <QuestionCard id={`${c.id}:${c.ask.requestId}`} questions={c.ask.questions} raw={c.ask.raw} onAnswer={(a) => act({ do: 'answer', chatId: c.id, requestId: c.ask!.requestId, answers: a })} />
          ) : (
            asked && <WholeRequest className="hm-read" reading={reading} {...asked} />
          )}
          {buttons}
        </div>
      )}
    </article>
  );
});

/* ---------- lists ---------- */

const goTo = (r: { chatId: Id | null; taskId: Id | null; projectId: Id }): HomeAct => (r.taskId ? { do: 'task', taskId: r.taskId, projectId: r.projectId } : { do: 'chat', chatId: r.chatId! });
const MOST = 12; // lines of a list before the rest is folded
const NEWS = 5; // and of what happened since the last look
const news = (n: number, one: string, many = one) => (n > 0 ? `${n} ${n === 1 ? one : many}` : null);

const AtWork = memo(function AtWork({ rows, quiet, needs, since, offline, reads, held, act }: { rows: WorkRow[]; quiet: HomeState['quiet']; needs: NeedCard[]; since: SinceRow[]; offline: boolean; reads: boolean; held: boolean; act: Act }) {
  const [all, setAll] = useSession('home:work', false);
  const [open, setOpen] = useSession('home:quiet', false);
  const over = (r: WorkRow): WorkRow => {
    if (needs.some((c) => c.id === r.chatId)) return { ...r, state: 'waiting', does: 'Needs you now', time: '' };
    const problem = since.find((x) => x.sign === 'problem' && (r.taskId ? x.taskId === r.taskId : x.chatId === r.chatId));
    return { ...r, state: problem ? 'problem' : 'done', does: problem?.text ?? 'Not at work any more', time: '' };
  };
  const work = useWas<{ rows: WorkRow[]; more: number }>((was) => holdRows(was && was.rows, rows, held, over));
  const rest = useWas<{ rows: WorkRow[]; more: number }>((was) => holdRows(was && was.rows, quiet.rows, held, (r) => ({ ...r, does: 'Not quiet any more', time: '' })));
  const quietLine = useWas<boolean>((was) => (held && was !== null ? was : quiet.rows.length > 0));
  const folded = work.rows.length - MOST;
  return (
    <Area title="At work now" className="hm-list" end={<small>{news(work.more, 'more began', 'more began') ?? 'tasks and terminals'}</small>}>
      <div className="hm-rows">
        {(all ? work.rows : work.rows.slice(0, MOST)).map((r) => (
          <WorkLine key={r.key} row={r} act={act} />
        ))}
      </div>
      {!work.rows.length && <p className="hm-none">{offline ? 'Not known until the app is connected again.' : reads ? `${STILL_READING}.` : needs.length ? 'Nothing else works now.' : 'No chat works now.'}</p>}
      {folded > 0 && (
        <Button aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${folded} more`}
        </Button>
      )}
      {quietLine && (
        <div className="hm-quiet">
          <span>{quiet.text || 'No quiet chat any more'}</span>
          <Button aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </Button>
        </div>
      )}
      {quietLine && open && (
        <div className="hm-rows">
          {rest.rows.map((r) => (
            <WorkLine key={r.key} row={r} act={act} />
          ))}
        </div>
      )}
    </Area>
  );
});

const WorkLine = memo(function WorkLine({ row: r, act }: { row: WorkRow; act: Act }) {
  return (
    <div className="ui-row act hm-row" data-item={r.key}>
      <AccountIcon account={r.account} tile />
      <button type="button" className="ui-row-main hm-name" title={`${r.name}: ${r.says}. ${r.does}`} onClick={() => act(goTo(r))}>
        <b>{r.name}</b>
        <small>{r.where}</small>
      </button>
      <span className="hm-does">
        <Sign is={r.state} title={r.says} />
        <span>{r.does}</span>
        <small>{r.time}</small>
      </span>
      <TrailButton large of={{ chatId: r.chatId }} />
    </div>
  );
});

const Since = memo(function Since({ rows, since, held, act }: { rows: SinceRow[]; since: string; held: boolean; act: Act }) {
  const [all, setAll] = useState(false);
  const shown = useWas<{ rows: SinceRow[]; more: number }>((was) => holdRows(was && was.rows, rows, held));
  const first = shown.rows.find((r) => r.act === 'Review');
  const folded = shown.rows.length - NEWS;
  return (
    <Area className="hm-since" title="Since you last looked" end={<small>{news(shown.more, 'new line', 'new lines') ?? clock(since)}</small>}>
      {(all ? shown.rows : shown.rows.slice(0, NEWS)).map((r) => (
        <div key={r.key} className="ui-row act" data-item={r.key}>
          <button type="button" className="ui-row-main" title={`${r.name}: ${r.text}`} onClick={() => act(goTo(r))}>
            <span className="hm-sign">{r.sign === 'moved' ? <Icon name="back" /> : <Sign is={r.sign === 'failed' ? 'crashed' : r.sign} />}</span>
            <span className="hm-name">
              <b>{r.name}</b>
              <small>
                {r.project}: {r.text}, <time dateTime={r.at}>{clock(r.at)}</time>
              </small>
            </span>
          </button>
          {r.trail && <TrailButton icon of={{ chatId: r.trail }} />}
          {r.act && (
            <Button kind={r === first ? 'filled' : 'text'} small={r === first} aria-label={`${r.act}: ${r.name}`} onClick={() => act(goTo(r))}>
              {r.act}
            </Button>
          )}
        </div>
      ))}
      {folded > 0 && (
        <Button aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${folded} more`}
        </Button>
      )}
    </Area>
  );
});

// All tasks that are ready, unless each of them has its own line in "Since you last looked".
const Ready = memo(function Ready({ ready, since, act }: { ready: ReadyTask[]; since: SinceRow[]; act: Act }) {
  const next = ready.find((r) => !since.slice(0, NEWS).some((x) => x.taskId === r.taskId && x.act === 'Review'));
  if (!next) return null;
  return (
    <Area className="hm-ready">
      <span title={ready.map((r) => r.name).join('\n')}>{readyText(ready)}</span>
      <Button title={next.name} onClick={() => act({ do: 'task', taskId: next.taskId, projectId: next.projectId })}>
        Review
      </Button>
    </Area>
  );
});

const WhatIsLeft = memo(function WhatIsLeft({ left }: { left: Left[] }) {
  return (
    <Area className="hm-left" title="What you can still use">
      {left.map((a) => (
        <div key={a.id} role="group" aria-label={a.account.name}>
          <AccountIcon account={a.account} />
          <h3>{a.account.name}</h3>
          {a.windows.map((w, i) => (
            <Fragment key={w.what}>
              <p className={w.low ? 'low' : undefined}>
                {w.left}% {w.what}
                {w.resets && `, ${w.resets}`}
              </p>
              {i === 0 && (
                <i className={w.low ? 'hm-meter low' : 'hm-meter'} aria-hidden="true">
                  <i style={{ width: `${w.left}%` }} />
                </i>
              )}
            </Fragment>
          ))}
          {a.pace.map((says) => (
            <p key={says} className="low">
              {says}
            </p>
          ))}
          {a.note && <p>{a.note}</p>}
        </div>
      ))}
    </Area>
  );
});

/* ---------- the first start ---------- */

function FirstStart({ folders, model, noAccount, act }: { folders: FoundFolder[]; model: Model; noAccount: string | null; act: Act }) {
  const hold = useHold();
  const shown = useWas<{ rows: (FoundFolder & { key: string })[] }>((was) => {
    const now = folders.map((f) => ({ ...f, key: f.project.id }));
    const { rows } = holdRows(was && was.rows, now, hold.held);
    return { rows: rows.map((f) => ({ ...f, chats: holdRows(was?.rows.find((x) => x.key === f.key)?.chats ?? null, f.chats, hold.held).rows })) };
  });
  const chats = folders.flatMap((f) => f.chats);
  const names = new Set(chats.map((c) => c.account.name));
  const accounts = names.has(IN_CLAUDE_APP.name) ? 0 : names.size; // 0: not known
  const setup = model.app.setup;
  const several = model.accounts.filter((a) => a.provider !== 'local').length;
  if (!chats.length) {
    return (
      <Empty
        title={noAccount ? 'First, an account' : 'Start your first chat'}
        actions={
          <>
            {noAccount && (
              <Button kind="filled" onClick={() => act({ do: 'setup' })}>
                Open Settings
              </Button>
            )}
            <Button kind={noAccount ? 'text' : 'filled'} title="First you choose the folder it works in" onClick={() => act({ do: 'new_chat' })}>
              New chat
            </Button>
            {!noAccount && <Button onClick={() => act({ do: 'guide' })}>Set up accounts</Button>}
          </>
        }
      >
        {noAccount ?? (model.app.readsOpenChats ? `${STILL_READING}.` : model.app.showOpenChats ? 'No chat is open on this Mac now. Start one here, or in a terminal: it shows here by itself.' : 'You have no project yet. The first chat starts with choosing its folder.')}
      </Empty>
    );
  }
  return (
    <>
      <header className="hm-title">
        <h1>
          {model.app.readsOpenChats ? STILL_READING : `${counted(chats.length, 'chat')} ${chats.length === 1 ? 'is' : 'are'} open on this Mac`}
        </h1>
        <p>
          {chats.length === 1 ? 'It runs outside this app' : `They run outside this app${accounts ? `, on ${inWords(accounts).toLowerCase()} ${accounts === 1 ? 'account' : 'accounts'}` : ''}`}. The app only reads {chats.length === 1 ? 'it' : 'them'}. Click one to see it.
        </p>
      </header>
      <div className="hm-folders" {...hold.on}>
        {shown.rows.map((f, i) => (
          <Folder key={f.project.id} folder={f} first={i === 0} act={act} />
        ))}
      </div>
      <footer className="hm-foot">
        {setup && !setup.completedAt && several > 1 ? (
          <p>
            Your {inWords(several).toLowerCase()} accounts can share their settings and skills.
            <Button title="Nothing changes before you apply it" onClick={() => act({ do: 'guide' })}>
              Choose what they share
            </Button>
            <Button title="It stays in Settings" onClick={() => act({ do: 'guide_off' })}>
              Not now
            </Button>
          </p>
        ) : (
          <Button onClick={() => act({ do: 'guide' })}>Set up accounts</Button>
        )}
      </footer>
    </>
  );
}

const Folder = memo(function Folder({ folder: { project, chats }, first, act }: { folder: FoundFolder; first: boolean; act: Act }) {
  const [all, setAll] = useState(false);
  const make = (
    <Button kind={first ? 'filled' : 'text'} onClick={() => act({ do: 'project', project })}>
      Make it a project
    </Button>
  );
  const more = chats.length - 4;
  return (
    <Area
      className={first ? 'hm-folder hm-first' : 'hm-folder'}
      title={
        <>
          {project.name} <small>{shortPath(project.repoPath)}</small>
        </>
      }
      end={
        <>
          {more > 0 && <Button aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `${more} more`}</Button>}
          {!first && make}
        </>
      }
    >
      <div className="hm-found">
        {(all ? chats : chats.slice(0, 4)).map((c) => (
          <button key={c.key} type="button" data-item={c.key} onClick={() => act({ do: 'chat', chatId: c.chatId })}>
            <Card>
              <span>
                <Sign is={c.state} title={c.says} />
                <b>{c.name}</b>
                <AccountIcon account={c.account} />
              </span>
              <small>{c.does}</small>
            </Card>
          </button>
        ))}
      </div>
      {first && (
        <p className="hm-make">
          {make} Then chats can work on tasks here, each on its own branch.
        </p>
      )}
    </Area>
  );
});
