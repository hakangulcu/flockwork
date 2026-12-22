// The home screen: what needs the user first, then what is at work, what happened since they last looked, and what is left of
// the limits. home.ts works out what there is; here it is drawn. Each part is drawn again only when its own data changed.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id, Project } from '../../shared/protocol';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { useSession } from '../state/session';
import { counted, homeOf, inWords, mergeAsks, placeCards, readyText, roomFor, share, type FoundFolder, type HomeState, type Left, type Merges, type NeedCard, type SinceRow, type Slots, type WorkRow } from '../home';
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

  const [size, setSize] = useState({ width: innerWidth, height: innerHeight - 56 });
  const box = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight })));
    ro.observe(el);
    const item = lastItem && el.querySelector<HTMLElement>(`[data-item="${CSS.escape(lastItem)}"]`);
    lastItem = '';
    if (item) (item.matches('button,[tabindex]') ? item : item.querySelector<HTMLElement>('button'))?.focus();
    return () => ro.disconnect();
  }, []);

  return (
    <div className="hm-box">
      <main className="hm" aria-label="Home" ref={box} onKeyDown={arrows} onClickCapture={(e) => (e.target as Element).closest('.trail-go') && leaveFrom(e.target as Element)}>
        <div className="hm-in">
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

function Work({ h, size, since, offline, view, noAccount, act }: { h: HomeState; size: { width: number; height: number }; since: string; offline: boolean; view: string; noAccount: string | null; act: Act }) {
  const calm = !h.needs.length && !offline;
  const [leftOpen, setLeftOpen] = useSession('home:left', false);
  // Opened or closed by hand holds until the next look; else it is open when nothing needs the user.
  const [sinceSet, setSinceSet] = useSession<{ since: string; open: boolean } | null>('home:since', null);
  const sinceOpen = h.since.length > 0 && (sinceSet?.since === since ? sinceSet.open : calm);
  const room = roomFor(size.width, size.height, { needs: h.needs.length > 0, since: sinceOpen && calm ? h.since.length : 0, left: leftOpen });
  const hide = useCallback(() => setSinceSet({ since, open: false }), [setSinceSet, since]);
  const hideLeft = useCallback(() => setLeftOpen(false), [setLeftOpen]);
  const news = sinceOpen && <Since rows={h.since} lines={room.news} since={since} act={act} onHide={hide} />;
  const ready = h.ready.filter((r) => !(sinceOpen && h.since.some((x) => x.taskId === r.taskId && x.act === 'Review')));
  const nothing = !h.open && !h.needs.length;
  return (
    <>
      <header className="hm-title">
        <h1>{h.title}</h1>
        {h.line && <p>{h.line}</p>}
        {h.elsewhere > 0 && (
          <p>
            {counted(h.elsewhere, 'more chat')} {h.elsewhere === 1 ? 'needs' : 'need'} you in other projects. <Button onClick={() => act({ do: 'view', view: 'all' })}>Show all</Button>
          </p>
        )}
      </header>
      <Needs cards={h.needs} room={room.cards} act={act} />
      {calm && news}
      {nothing && !offline && (
        <Empty
          title={h.since.length ? undefined : 'Nothing is open here'}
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
      )}
      {!nothing && (
        <div className="hm-pair">
          <List id="tasks" title="Tasks at work" rows={h.tasks} lines={room.lines} none="No chat of a task works now." act={act} />
          <List id="terminals" title="In your terminals" rows={h.terminals} lines={room.lines} none={h.needs.length ? 'No chat is open in a terminal, or all of them need you.' : 'No chat is open in a terminal.'} act={act} />
        </div>
      )}
      {!calm && news}
      {leftOpen && <WhatIsLeft left={h.left} onHide={hideLeft} />}
      <footer className="hm-foot">
        {ready.length > 0 && (
          <p>
            {readyText(ready)}
            <Button title={ready.map((r) => r.name).join(', ')} onClick={() => act({ do: 'task', taskId: ready[0]!.taskId, projectId: ready[0]!.projectId })}>
              Review
            </Button>
          </p>
        )}
        {h.since.length > 0 && !sinceOpen && (
          <Button aria-expanded={false} onClick={() => setSinceSet({ since, open: true })}>
            Since you last looked <Icon name="down" />
          </Button>
        )}
        {!leftOpen && h.left.length > 0 && (
          <Button aria-expanded={false} onClick={() => setLeftOpen(true)}>
            What you can still use <Icon name="down" />
          </Button>
        )}
      </footer>
    </>
  );
}

/* ---------- needs you ---------- */

const Needs = memo(function Needs({ cards, room, act }: { cards: NeedCard[]; room: number; act: Act }) {
  const box = useRef<HTMLElement>(null);
  const [all, setAll] = useSession('home:all', false);
  const [over, setOver] = useState(false);
  const [writing, setWriting] = useState(false);
  const [wide, setWide] = useState<Id | null>(null); // the card that shows a whole question or command
  const was = useRef<Slots>({ slots: [], rest: [], folded: false, all: false });
  const place = placeCards(was.current, cards.map((c) => c.id), room, all, over || writing);
  useLayoutEffect(() => {
    was.current = place;
  });
  // A keyboard user holds the cards as the pointer does. A plain click leaves the focus on a button, which holds nothing.
  const look = () => setWriting(!!box.current?.contains(document.activeElement) && !!document.activeElement?.matches('input,textarea,select,:focus-visible'));
  // The card with the focus is gone: go on at the next one, not at the top of the window.
  const focused = useRef(-1);
  useLayoutEffect(() => {
    look();
    if (focused.current < 0 || (document.activeElement && document.activeElement !== document.body)) return;
    const next = [...(box.current?.querySelectorAll<HTMLElement>('article') ?? [])];
    next[Math.min(focused.current, next.length - 1)]?.focus();
    focused.current = -1;
  }, [cards]);
  useEffect(() => {
    if (!cards.length) setAll(false);
  }, [cards.length, setAll]);

  if (!place.slots.length) return null;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const rest = place.rest.flatMap((id) => byId.get(id) ?? []);
  return (
    <section
      className="hm-needs"
      aria-label="Needs you"
      ref={box}
      style={{ '--cards': room } as React.CSSProperties}
      onMouseEnter={() => setOver(true)}
      onMouseLeave={() => setOver(false)}
      onFocus={(e) => {
        focused.current = [...box.current!.querySelectorAll('article')].findIndex((x) => x.contains(e.target));
        look();
      }}
      onBlur={(e) => {
        if (e.relatedTarget) focused.current = -1;
        requestAnimationFrame(look);
      }}
    >
      {place.slots.map((id, i) => {
        const card = id && byId.get(id);
        return card ? <Need key={card.id} card={card} place={i} wide={wide === card.id} onWide={setWide} act={act} /> : <div key={`gone-${i}`} className="hm-gone" aria-hidden="true" />;
      })}
      {place.folded && (
        <article className="hm-card" tabIndex={-1} aria-label={counted(rest.length, 'more', 'more')}>
          {rest.length > 0 && (
            <>
              <h2>{inWords(rest.length)} more</h2>
              {rest.slice(0, 3).map((c) => (
                <button key={c.id} type="button" className="hm-more" data-item={`more:${c.id}`} title={`${c.word}: ${c.text}`} onClick={() => act({ do: 'chat', chatId: c.id })}>
                  <Sign is={c.shape} title={c.word} />
                  <span>{c.name}</span>
                  {c.who && <small>{c.who}</small>}
                </button>
              ))}
              <Actions>
                <Button onClick={() => setAll(true)}>Show all {inWords(cards.length).toLowerCase()}</Button>
              </Actions>
            </>
          )}
        </article>
      )}
      {all && cards.length > room && (
        <Actions className="hm-fewer">
          <Button onClick={() => setAll(false)}>Show fewer</Button>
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
  const [text, cut] = useCut<HTMLParagraphElement>(`${c.text} ${c.code} ${c.waits}`);
  const answers = p && ((p.short && !cut) || wide);
  const key = p && `${c.id}:${p.requestId}`;
  return (
    <article
      ref={card}
      className={wide ? 'hm-card hm-wide' : 'hm-card'}
      tabIndex={0}
      data-item={c.id}
      aria-label={`${c.name}: ${c.word}`}
      title={[c.project, c.who].filter(Boolean).join(' / ')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) open();
        if (e.key === 'Escape' && wide) {
          e.stopPropagation(); // back to the short card only
          onWide(null);
        }
      }}
    >
      <div className="hm-top">
        <Chip is={c.shape}>{c.word}</Chip>
        {c.who && <small>{c.who}</small>}
        <AccountIcon account={c.account} tile />
      </div>
      <h2>{c.name}</h2>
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
        <p className="hm-text" ref={text}>
          {c.code && p?.short ? (
            <>
              {c.text} <code className="literal">{c.code}</code>?
            </>
          ) : p?.short ? (
            <span className="literal">{c.text}</span>
          ) : (
            c.text
          )}{' '}
          {c.waits}
        </p>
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
        {wide ? <Button onClick={() => widen(false)}>Less</Button> : !c.ask && !answers && <Button onClick={open}>{c.open}</Button>}
      </Actions>
    </article>
  );
});

/* ---------- lists ---------- */

const List = memo(function List({ id, title, rows, lines, none, act }: { id: string; title: string; rows: WorkRow[]; lines: number; none: string; act: Act }) {
  const [all, setAll] = useSession(`home:${id}`, false);
  const more = rows.length - lines;
  return (
    <Area
      title={title}
      className="hm-list"
      end={
        more > 0 && (
          <Button aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `${more} more`}
          </Button>
        )
      }
    >
      {(all ? rows : rows.slice(0, lines)).map((r) => (
        <WorkLine key={r.key} row={r} act={act} />
      ))}
      {!rows.length && <p className="hm-none">{none}</p>}
    </Area>
  );
});

const goTo = (r: { chatId: Id | null; taskId: Id | null; projectId: Id }): HomeAct => (r.taskId ? { do: 'task', taskId: r.taskId, projectId: r.projectId } : { do: 'chat', chatId: r.chatId! });

// "What happened" shows on the line that is pointed at or has the focus: on each it would be noise.
const WorkLine = memo(function WorkLine({ row: r, act }: { row: WorkRow; act: Act }) {
  return (
    <div data-item={r.key}>
      <Row lead={<AccountIcon account={r.account} tile state={r.state} />} name={r.name} title={`${r.name}: ${r.says}. ${r.does}`} onOpen={() => act(goTo(r))} end={<TrailButton large of={{ chatId: r.chatId }} />}>
        {r.does}
      </Row>
    </div>
  );
});

const Since = memo(function Since({ rows, lines, since, act, onHide }: { rows: SinceRow[]; lines: number; since: string; act: Act; onHide(): void }) {
  const [all, setAll] = useState(false);
  const first = rows.find((r) => r.act === 'Review');
  const more = rows.length - lines;
  const day = new Date(since).toDateString() === new Date().toDateString() ? '' : `${new Date(since).toLocaleDateString('en', { weekday: 'long' })} `;
  return (
    <Area
      className="hm-list hm-since"
      title={
        <>
          Since you last looked <small>{day ? `${day}${clock(since)}` : `at ${clock(since)}`}</small>
        </>
      }
      end={
        <>
          {more > 0 && (
            <Button aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `${more} more`}
            </Button>
          )}
          <Button onClick={onHide}>Hide</Button>
        </>
      }
    >
      {(all ? rows : rows.slice(0, lines)).map((r) => (
        <div key={r.key} data-item={r.key}>
          <Row
            lead={<span className="hm-sign">{r.sign === 'moved' ? <Icon name="back" /> : <Sign is={r.sign === 'done' ? 'done' : 'crashed'} />}</span>}
            name={r.name}
            title={`${r.name}: ${r.text}`}
            onOpen={() => act(goTo(r))}
            end={
              <>
                {r.trail && <TrailButton large of={{ chatId: r.trail }} />}
                <time dateTime={r.at}>{clock(r.at)}</time>
                <span className="hm-act">
                  {r.act && (
                    <Button kind={r === first ? 'filled' : 'text'} aria-label={`${r.act}: ${r.name}`} onClick={() => act(goTo(r))}>
                      {r.act}
                    </Button>
                  )}
                </span>
              </>
            }
          >
            {r.text}
          </Row>
        </div>
      ))}
    </Area>
  );
});

const WhatIsLeft = memo(function WhatIsLeft({ left, onHide }: { left: Left[]; onHide(): void }) {
  return (
    <Area title="What you can still use" end={<Button onClick={onHide}>Hide</Button>}>
      <div className="hm-left">
        {left.map((a) => (
          <div key={a.id} role="group" aria-label={a.account.name}>
            <h3>
              <AccountIcon account={a.account} />
              {a.account.name}
            </h3>
            {a.windows.map((w) => (
              <div key={w.what}>
                <p>
                  <span>
                    {w.left}% {w.what}
                  </span>
                  <small>{w.resets}</small>
                </p>
                <i className="hm-meter" aria-hidden="true">
                  <i style={{ width: `${w.left}%` }} />
                </i>
              </div>
            ))}
            {a.note && <small>{a.note}</small>}
          </div>
        ))}
      </div>
    </Area>
  );
});

/* ---------- the first start ---------- */

function FirstStart({ folders, model, noAccount, act }: { folders: FoundFolder[]; model: Model; noAccount: string | null; act: Act }) {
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
      <div className="hm-folders">
        {folders.map((f, i) => (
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
