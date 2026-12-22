// The home screen: what needs the user and what is at work; beside it what happened since they last looked and what is left of
// the limits. home.ts works out what there is; here it is drawn. Each part is drawn again only when its own data changed, and
// nothing that arrives moves what the user points at.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Id, Project } from '../../shared/protocol';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { useSession } from '../state/session';
import { counted, holdRows, homeOf, inWords, mergeAsks, placeCards, readyText, roomFor, share, type FoundFolder, type HomeState, type Left, type Merges, type NeedCard, type ReadyTask, type SinceRow, type Slots, type WorkRow } from '../home';
import { Model, clock, shortPath } from '../model';
import { AllowButton, RequestButton } from './AllowButton';
import { QuestionCard } from './chat';
import { Icon } from './icons';
import { AccountIcon, Actions, Area, Button, Card, Chip, Empty, Row, Sign } from './parts';
import { TrailButton } from './TrailButton';
import { useCut } from './useCut';
import { ToolInput } from './writePreview';
import './home.css';

export type HomeAct =
  | { do: 'chat'; chatId: Id }
  | { do: 'task'; taskId: Id; projectId: Id }
  | { do: 'allow' | 'deny'; chatId: Id; requestId: string }
  | { do: 'answer'; chatId: Id; requestId: string; answers: Record<string, string> | null }
  | { do: 'stop' | 'restart'; chatId: Id; name: string }
  | { do: 'move'; chatId: Id; accountId: Id; to: string; name: string }
  | { do: 'project'; project: Project } // make it one of the user's own
  | { do: 'view'; view: string }
  | { do: 'new_chat' | 'guide' | 'guide_off' | 'setup' };
type Act = (a: HomeAct) => void;

let lastItem = ''; // where the user went from here: back on it when they return
const leaveFrom = (el: Element | null) => {
  lastItem = el?.closest<HTMLElement>('[data-item]')?.dataset.item ?? '';
};

const NARROW = 900; // below this the second column stands under the first

export function Home({ model, view, conn, since, noAccount, onAct, onMerges, children }: {
  model: Model;
  view: string;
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
  const h = useMemo(() => (last.current = share(last.current as HomeState, homeOf(model, view, merges, since))), [model, view, merges, since]);
  const latest = useRef(onAct);
  latest.current = onAct;
  const act = useCallback<Act>((a) => {
    if (a.do === 'chat' || a.do === 'task') leaveFrom(document.activeElement);
    latest.current(a);
  }, []);

  const [size, setSize] = useState({ narrow: innerWidth < NARROW, room: roomFor(innerHeight - 56) });
  const box = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const scale = parseFloat(getComputedStyle(el).getPropertyValue('--normal')) / 14 || 1;
      const next = { narrow: el.clientWidth / scale < NARROW, room: roomFor(el.clientHeight, scale) };
      setSize((s) => share(s, next));
    });
    ro.observe(el);
    const item = lastItem && el.querySelector<HTMLElement>(`[data-item="${CSS.escape(lastItem)}"]`);
    lastItem = '';
    if (item) (item.matches('button,[tabindex]') ? item : item.querySelector<HTMLElement>('button'))?.focus();
    return () => ro.disconnect();
  }, []);

  return (
    <div className="hm-box">
      <main className="hm" aria-label="Home" ref={box} onKeyDown={arrows} onClickCapture={(e) => (e.target as Element).closest('.trail-go') && leaveFrom(e.target as Element)}>
        <div className={size.narrow ? 'hm-in narrow' : 'hm-in'}>
          {h.folders && !model.offline ? (
            <FirstStart folders={h.folders} model={model} noAccount={noAccount} act={act} />
          ) : (
            <Work h={h} size={size} since={since} offline={model.offline} view={view} noAccount={noAccount} act={act} />
          )}
        </div>
      </main>
      {children}
    </div>
  );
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

// Whether the user points at a part of Home, or the keyboard is in it: until they leave, nothing in it moves. A plain click
// leaves the focus on a button, which holds nothing.
function useHold() {
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [keys, setKeys] = useState(false);
  const look = useCallback(() => setKeys(!!box.current?.contains(document.activeElement) && !!document.activeElement?.matches('input,textarea,select,:focus-visible')), []);
  useEffect(() => {
    const away = () => setOver(false);
    addEventListener('blur', away);
    return () => removeEventListener('blur', away);
  }, []);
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

function Work({ h, size, since, offline, view, noAccount, act }: { h: HomeState; size: { narrow: boolean; room: number }; since: string; offline: boolean; view: string; noAccount: string | null; act: Act }) {
  const main = useHold();
  const side = useHold();
  const held = main.held || (size.narrow && side.held); // one under the other, the first column moves the second
  const [all, setAll] = useSession('home:all', false);
  const ids = h.needs.map((c) => c.id);
  const place = useWas<Slots>((was) => placeCards(was ?? NO_SLOTS, ids, size.room, all, held && !!was));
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
        {h.elsewhere > 0 && (
          <p>
            {counted(h.elsewhere, 'more chat')} {h.elsewhere === 1 ? 'needs' : 'need'} you in other projects. <Button onClick={() => act({ do: 'view', view: 'all' })}>Show all</Button>
          </p>
        )}
      </header>
      <div className="hm-col" {...main.on}>
        <Needs cards={h.needs} place={place} room={size.room} all={all} onAll={setAll} box={main.on.ref} look={main.look} act={act} />
        {nothing && !offline ? (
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
            {noAccount ?? `Start a chat here, or in a terminal: it shows here by itself.${view === 'all' ? '' : ' To change code, start a task.'}`}
          </Empty>
        ) : (
          <AtWork rows={h.work} quiet={h.quiet} needs={h.needs} offline={offline} held={held} act={act} />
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

const Needs = memo(function Needs({ cards, place, room, all, onAll, box, look, act }: { cards: NeedCard[]; place: Slots; room: number; all: boolean; onAll(all: boolean): void; box: RefObject<HTMLElement | null>; look(): void; act: Act }) {
  const [wide, setWide] = useState<Id | null>(null); // the card that shows a whole question or command
  // The card with the focus is gone: go on at the next one, not at the top of the window.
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
      className="hm-needs"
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
        return card ? <Need key={card.id} card={card} place={i} wide={wide === card.id} onWide={setWide} act={act} /> : <div key={`gone-${i}`} className="hm-gone" aria-hidden="true" />;
      })}
      {place.folded && (
        <article className="hm-card hm-rest" tabIndex={-1} aria-label={counted(rest.length, 'more', 'more')}>
          {rest.length > 0 && (
            <>
              <header>
                <h2>{inWords(rest.length)} more</h2>
                <Button onClick={() => onAll(true)}>Show all {inWords(cards.length).toLowerCase()}</Button>
              </header>
              {place.rest.slice(0, 3).map((id, i) => {
                const c = id && byId.get(id);
                return c ? (
                  <button key={c.id} type="button" className="hm-more" data-item={`more:${c.id}`} title={`${c.word}: ${c.text}`} onClick={() => act({ do: 'chat', chatId: c.id })}>
                    <Sign is={c.shape} title={c.word} />
                    <span>{c.name}</span>
                    <small>{c.where}</small>
                  </button>
                ) : (
                  <span key={`gone-${i}`} className="hm-more" />
                );
              })}
            </>
          )}
        </article>
      )}
      {all && cards.length > room && (
        <Actions className="hm-fewer">
          <Button onClick={() => onAll(false)}>Show fewer</Button>
        </Actions>
      )}
    </section>
  );
});

const Need = memo(function Need({ card: c, place, wide, onWide, act }: { card: NeedCard; place: number; wide: boolean; onWide(id: Id | null): void; act: Act }) {
  const open = () => act({ do: 'chat', chatId: c.id });
  const card = useRef<HTMLElement>(null);
  const widen = (on: boolean) => {
    card.current?.focus({ preventScroll: true }); // the button that was pressed goes: Escape still finds the card
    onWide(on ? c.id : null);
  };
  const p = c.pending;
  // Allow only for what can be read: all of it stands on this card, or the user opened it.
  const [text, cut] = useCut<HTMLElement>(`${c.text} ${c.code}`);
  const answers = p && ((p.short && !cut) || wide);
  const key = p && `${c.id}:${p.requestId}`;
  return (
    <article
      ref={card}
      className={['hm-card', c.shape !== 'waiting' && 'bad', wide && 'hm-wide'].filter(Boolean).join(' ')}
      tabIndex={0}
      data-item={c.id}
      aria-label={`${c.name}: ${c.word}`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) open();
        if (e.key === 'Escape' && wide) {
          e.stopPropagation(); // back to the short card only
          onWide(null);
        }
      }}
    >
      <div className="hm-top">
        <AccountIcon account={c.account} tile />
        <div>
          <h2 title={c.name}>{c.name}</h2>
          <small>{c.where}</small>
        </div>
        <Chip is={c.shape}>{c.word}</Chip>
      </div>
      {wide && c.ask ? (
        <QuestionCard id={`${c.id}:${c.ask.requestId}`} questions={c.ask.questions} raw={c.ask.raw} onAnswer={(a) => act({ do: 'answer', chatId: c.id, requestId: c.ask!.requestId, answers: a })} />
      ) : wide && p ? (
        <>
          <p>{c.text}</p>
          <div className="hm-input">
            <ToolInput tool={p.tool} input={p.input} />
          </div>
        </>
      ) : (
        <div className={c.code && p?.short ? 'hm-text hm-code literal' : p?.short ? 'hm-text literal' : 'hm-text'} title={c.code && p?.short ? c.text : undefined} ref={text as (el: HTMLDivElement | null) => void}>
          {(p?.short && c.code) || c.text}
        </div>
      )}
      <Actions>
        {c.ask && !wide && (
          <Button aria-expanded={false} onClick={() => widen(true)}>
            Answer
          </Button>
        )}
        {answers && (
          <>
            <AllowButton requestKey={key!} place={place} onAllow={() => act({ do: 'allow', chatId: c.id, requestId: p.requestId })} />
            <RequestButton requestKey={key!} place={place} onPress={() => act({ do: 'deny', chatId: c.id, requestId: p.requestId })}>
              Deny
            </RequestButton>
          </>
        )}
        {p && !answers && (
          <Button aria-expanded={false} title="All that it asks for, and Allow or Deny" onClick={() => widen(true)}>
            See what
          </Button>
        )}
        {c.can === 'stop' && (
          <Button kind="filled" title="Ends its turn and stops it. It goes on when you write to it." onClick={() => act({ do: 'stop', chatId: c.id, name: c.name })}>
            Stop
          </Button>
        )}
        {c.can === 'restart' && (
          <Button kind="filled" title="Starts its CLI again. The chat keeps what it knew." onClick={() => act({ do: 'restart', chatId: c.id, name: c.name })}>
            Restart
          </Button>
        )}
        {c.move && (
          <Button kind="filled" onClick={() => act({ do: 'move', chatId: c.id, accountId: c.move!.id, to: c.move!.name, name: c.name })}>
            Move to {c.move.name}
          </Button>
        )}
        {wide && <Button onClick={() => widen(false)}>Less</Button>}
        <Button onClick={open}>{c.open}</Button>
        {c.waits && <small>{c.waits}</small>}
      </Actions>
    </article>
  );
});

/* ---------- lists ---------- */

const goTo = (r: { chatId: Id | null; taskId: Id | null; projectId: Id }): HomeAct => (r.taskId ? { do: 'task', taskId: r.taskId, projectId: r.projectId } : { do: 'chat', chatId: r.chatId! });
const MOST = 12; // lines of a list before the rest is folded
const news = (n: number, one: string, many = one) => (n > 0 ? `${n} ${n === 1 ? one : many}` : null);

const AtWork = memo(function AtWork({ rows, quiet, needs, offline, held, act }: { rows: WorkRow[]; quiet: HomeState['quiet']; needs: NeedCard[]; offline: boolean; held: boolean; act: Act }) {
  const [all, setAll] = useSession('home:work', false);
  const [open, setOpen] = useSession('home:quiet', false);
  const over = (r: WorkRow): WorkRow => (needs.some((c) => c.id === r.chatId) ? { ...r, state: 'waiting', does: 'Needs you now', time: '' } : { ...r, state: 'done', does: 'Not at work any more', time: '' });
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
      {!work.rows.length && <p className="hm-none">{offline ? 'Not known until the app is connected again.' : needs.length ? 'Nothing else works now.' : 'No chat works now.'}</p>}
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
  const folded = shown.rows.length - 5;
  const day = new Date(since).toDateString() === new Date().toDateString() ? '' : `${new Date(since).toLocaleDateString('en', { weekday: 'long' })} `;
  return (
    <Area className="hm-since" title="Since you last looked" end={<small>{news(shown.more, 'new line', 'new lines') ?? `${day}${clock(since)}`}</small>}>
      {(all ? shown.rows : shown.rows.slice(0, 5)).map((r) => (
        <div key={r.key} className="ui-row act" data-item={r.key}>
          <button type="button" className="ui-row-main" title={`${r.name}: ${r.text}`} onClick={() => act(goTo(r))}>
            <span className="hm-sign">{r.sign === 'moved' ? <Icon name="back" /> : <Sign is={r.sign === 'done' ? 'done' : 'crashed'} />}</span>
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

// Tasks that are ready, unless "Since you last looked" says so.
const Ready = memo(function Ready({ ready, since, act }: { ready: ReadyTask[]; since: SinceRow[]; act: Act }) {
  const rest = ready.filter((r) => !since.some((x) => x.taskId === r.taskId && x.act === 'Review'));
  if (!rest.length) return null;
  return (
    <Area className="hm-ready">
      <span>{readyText(rest)}</span>
      <Button title={rest.map((r) => r.name).join(', ')} onClick={() => act({ do: 'task', taskId: rest[0]!.taskId, projectId: rest[0]!.projectId })}>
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
  const accounts = new Set(chats.map((c) => c.account.name)).size;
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
        {noAccount ?? (model.app.showOpenChats ? 'No chat is open on this Mac now. Start one here, or in a terminal: it shows here by itself.' : 'You have no project yet. The first chat starts with choosing its folder.')}
      </Empty>
    );
  }
  return (
    <>
      <header className="hm-title">
        <h1>
          {counted(chats.length, 'chat')} {chats.length === 1 ? 'is' : 'are'} open on this Mac
        </h1>
        <p>
          {chats.length === 1 ? 'It runs outside this app' : `They run outside this app, on ${inWords(accounts).toLowerCase()} ${accounts === 1 ? 'account' : 'accounts'}`}. The app only reads {chats.length === 1 ? 'it' : 'them'}. Click one to see it.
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
