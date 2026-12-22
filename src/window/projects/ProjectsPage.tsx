// All projects: a column for each, with its small map standing upright. At the top hangs what goes on, each chat under the one
// that started it; on the same line follows what came out. columns.ts says what there is, kept.ts which are whole.
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id, Project } from '../../shared/protocol';
import { Card, Said, Sign, Time, lasted } from '../calm/parts';
import { Icon } from '../components/icons';
import { Menu } from '../components/parts';
import { atWorkWords, countOf, NOBODY_WAITS } from '../counts';
import { overChat } from '../map/next/over/Over';
import type { OverActs } from '../map/next/over/state';
import { clock, STILL_READING, type Model } from '../model';
import { sameThing, type Thing } from '../side/thing';
import { kept as same } from '../state/same';
import { useSession } from '../state/session';
import { moved } from '../state/tabs';
import { columnsOf, dayOf, firstOf, fitted, flat, type Column, type Letter, type Piece, type Rest, type TalkRow } from './columns';
import { openOf, type Act, type Kept } from './kept';
import { wingOf, type Dot } from './wing';
import './projects.css';

const LEAST = 360; // px of a column
const WIDEST = 560;
const GAP = 40;
const STACK = 240; // of the folded ones, at the right
const NARROW = 336; // of a column beside them, at least
const SIDES = 64; // both edges of the page
const PIECE = 104; // px of a card with its gap, about: how many fit
const OVER = 300; // px of the page that are not for cards
const EDGE = 12; // px between a card with a question and the edge of the page
const FEW = 3; // of those that rest, at first
const SOME = 15; // and once their number was pressed
const OLD = 10 * 60_000; // a sentence says its age from then on

export interface ProjectsPageProps {
  model: Model;
  projects: readonly Project[]; // in the order of the tabs, the hidden ones too
  ready: ReadonlyMap<Id, string>; // tasks that are ready to merge or to push, in words
  kept: Kept;
  onKeep(act: Act, id: Id): void;
  opened: Thing | null; // at the right
  sideWidth: number; // px that it covers
  onOpen(thing: Thing): void;
  onMap(projectId: Id): void;
  onTask(projectId: Id, taskId: Id): void;
  onOrder(ids: Id[]): void;
  onNewChat(projectId: Id): void;
  onNewProject(): void;
  acts: OverActs; // to answer in the card, as on the map
  children?: ReactNode; // what lies over it: messages of the app
}

const glide = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth');

// Under the title: who needs him, in this order.
const TONES = ['asks', 'failed', 'quiet'] as const;
interface Note {
  id: Id; // of the chat
  tone: (typeof TONES)[number];
  says: string;
  text: string; // of a hidden project, where its question itself is said
}

const Acts = createContext<OverActs | null>(null);

// One of each tone; it opens the first of them.
const summed = (notes: readonly Note[]): Note[] =>
  TONES.flatMap((tone) => {
    const [first, ...more] = notes.filter((x) => x.tone === tone);
    const n = more.length + 1;
    return first ? [{ ...first, says: tone === 'asks' ? `${n} chats wait for you` : tone === 'failed' ? `${n} failed` : `${n} silent` }] : [];
  });

let left: { id: Id; y: number } | null = null; // the project he went to from here: back on it when he returns

export function ProjectsPage(props: ProjectsPageProps) {
  const { model, projects, ready, kept, onKeep, opened, sideWidth, onOpen, onOrder, children } = props;

  /* ---------- what there is ---------- */

  const was = useRef<Column[]>([]);
  const beat = Math.floor(model.now / 30_000);
  const count = countOf(model);
  const need = new Set(count.waits.map((c) => c.id));
  // A new line of a transcript makes a new model, but nothing new here.
  const all = useMemo(() => (was.current = same(columnsOf(model, ready, was.current), was.current)), [model.app, model.offline, ready, beat, [...need].join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = new Map(all.map((c) => [c.id, c]));
  const [shown, hidden] = [projects.filter((p) => !kept.hidden.includes(p.id)), projects.filter((p) => kept.hidden.includes(p.id))].map((list) => list.flatMap((p) => byId.get(p.id) ?? [])) as [Column[], Column[]];

  /* ---------- the room, and who is a whole column in it ---------- */

  const [room, setRoom] = useState({ width: 0, cols: 0, beside: 0, height: 0 });
  const page = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = page.current!;
    const look = () => {
      if (!el.clientWidth) return; // behind another page
      const width = el.clientWidth - SIDES;
      const next = { width, cols: Math.max(1, Math.floor((width + GAP) / (LEAST + GAP))), beside: Math.max(1, Math.floor((width - STACK) / (NARROW + GAP))), height: el.clientHeight };
      setRoom((r) => (r.width === next.width && r.height === next.height ? r : next));
    };
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Order is made at the door: when he comes in, folds one, or changes the window. Not because something goes on somewhere.
  const ids = shown.map((c) => c.id).toSorted().join();
  const whole = useMemo(
    () => openOf(shown.map((c) => ({ id: c.id, asks: c.asks.length > 0, failed: c.failed > 0, works: c.agents > 0 || flat(c.pieces).some((x) => x.is === 'works' || x.is === 'quiet'), at: c.last?.at ?? '' })), kept, room),
    [ids, kept, room.cols, room.beside], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // A card with a question stands whole in sight when he comes in. Where the open talks above it push it below the edge, they
  // are one line, and stay so until the window changes.
  const [short, setShort] = useState<readonly Id[]>([]); // the chats above which the talk is short
  useLayoutEffect(() => setShort([]), [room.width, room.height]);
  useLayoutEffect(() => {
    const el = page.current!;
    if (!room.height) return;
    const end = el.getBoundingClientRect().top - el.scrollTop + room.height - EDGE;
    const more = [...el.querySelectorAll('.pj-col .c-card[data-asks]')].flatMap((card) =>
      card.getBoundingClientRect().bottom <= end ? [] : [...card.closest('.pj-col')!.querySelectorAll<HTMLElement>('.pj-letters')].filter((t) => t.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).map((t) => t.dataset.of!),
    );
    if (more.length) setShort((was) => [...was, ...more]);
  });
  const [open, folded] = [shown.filter((c) => whole.has(c.id)), shown.filter((c) => !whole.has(c.id))];
  const stack = folded.length > 0 ? STACK + GAP : 0;
  const there = Math.min(stack ? room.beside : room.cols, open.length) || 1; // columns that he sees at once
  const wide = Math.min(WIDEST, (room.width - stack - (there - 1) * GAP) / there);
  const seen = Math.max(1, Math.floor((room.width - Math.max(sideWidth, stack) + GAP + 1) / (wide + GAP)));

  // Where he is in the columns, when there are more than he sees.
  const strip = useRef<HTMLDivElement>(null);
  const [from, setFrom] = useState(0);
  const onScroll = () => setFrom(Math.round((strip.current?.scrollLeft ?? 0) / (wide + GAP)));
  // What is open at the right lies over the columns: they keep their width and slide only so far that the pressed one is in sight,
  // and back when it is shut.
  const before = useRef<number | null>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    if (!sideWidth) {
      if (before.current !== null) el.scrollTo({ left: before.current, behavior: glide() });
      before.current = null;
      return;
    }
    const pressed = el.querySelector('[data-lit]');
    if (!pressed) return;
    const lit = (pressed.closest('.pj-row') ?? pressed).getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const over = Math.min(lit.right - (box.right - sideWidth - SIDES / 2), lit.left - box.left - SIDES / 2);
    if (over <= 0) return;
    before.current ??= el.scrollLeft;
    // To the edge of a column, but never past the one that was pressed.
    const cols = [...el.querySelectorAll('.pj-col')];
    const mine = cols.findIndex((c) => c.contains(pressed));
    el.scrollTo({ left: Math.min(Math.ceil((el.scrollLeft + over) / (wide + GAP)), mine < 0 ? cols.length : mine) * (wide + GAP), behavior: glide() });
  }, [opened, sideWidth]); // eslint-disable-line react-hooks/exhaustive-deps
  const right = open.slice(from + seen);
  const turn = (by: number) => strip.current?.scrollBy({ left: by * (wide + GAP), behavior: glide() });

  useEffect(() => {
    if (!left || !room.cols) return;
    page.current!.scrollTop = left.y;
    page.current!.querySelector<HTMLElement>(`[data-head="${CSS.escape(left.id)}"]`)?.focus({ preventScroll: true });
    left = null;
  }, [room.cols]);

  /* ---------- what he does ---------- */

  const [older, setOlder] = useSession<Id[]>('projects:older', []); // of these he wants to see more of what rests
  const latest = useRef(props);
  latest.current = props;
  const act = useMemo<Doing>(
    () => ({
      open: (t) => latest.current.onOpen(t),
      keep: (what, id) => latest.current.onKeep(what, id),
      task: (projectId, id) => latest.current.onTask(projectId, id),
      chat: (id) => latest.current.onNewChat(id),
      older: (id) => setOlder((was) => (was.includes(id) ? was.filter((x) => x !== id) : [...was, id])),
      menu: (c, x, y) => setMenu({ c, x, y }),
      map(id) {
        left = { id, y: page.current?.scrollTop ?? 0 };
        latest.current.onMap(id);
      },
    }),
    [setOlder],
  );
  const [menu, setMenu] = useState<{ c: Column; x: number; y: number } | null>(null);
  const names = open.map((c) => c.id);
  const move = (id: Id, by: number) => {
    const to = names.indexOf(id) + by;
    if (names.includes(id) && names[to]) place(id, names[to]);
  };
  // In the place of that one, among all of them: a tab moves with it.
  const place = (id: Id, on: Id) => {
    const order = projects.map((p) => p.id);
    onOrder(moved(order, id, order.indexOf(on)));
  };
  const [held, setHeld] = useState<Id | null>(null);
  const carry = useCarry(page, { hold: setHeld, over: place, fold: (id) => whole.has(id) && onKeep('fold', id), unfold: (id) => whole.has(id) || onKeep('open', id) });

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.defaultPrevented || at.closest('.ov,input,textarea')) return; // he answers
    const id = at.dataset.head;
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.altKey) {
      if (!id || !by) return;
      move(id, by);
    } else if (id && e.key.toLowerCase() === 'f') {
      onKeep(whole.has(id) ? 'fold' : 'open', id);
    } else if (id && e.key.toLowerCase() === 'h') {
      const heads = [...page.current!.querySelectorAll<HTMLElement>('[data-head]')];
      const n = heads.indexOf(at);
      (heads[n + 1] ?? heads[n - 1])?.focus();
      onKeep('hide', id);
    } else if (id && e.key.toLowerCase() === 'n' && !byId.get(id)?.found) act.chat(id);
    else if (!walk(page.current!, at, e.key)) return;
    e.preventDefault();
  };

  /* ---------- the page ---------- */

  const notesOf = (c: Column): Note[] => [
    ...c.asks.map((a) => ({ id: a.chatId, tone: 'asks' as const, says: `${a.name} waits for you`, text: a.text || `${a.name} waits for you` })),
    ...flat(c.pieces).flatMap((x) => {
      if (!need.has(x.id) || (x.is !== 'failed' && x.is !== 'quiet')) return [];
      const says = x.is === 'failed' ? `${x.name} failed` : `${x.name} silent for ${lasted(model.now - Date.parse(x.since!))}`;
      return [{ id: x.id, tone: x.is, says, text: says }];
    }),
  ];
  // From three on who ask, how many they are says more than their names.
  const asking = shown.reduce((n, c) => n + c.asks.length, 0);
  const notes = shown.flatMap(notesOf).sort((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone));
  const through = hidden.flatMap((c) => {
    const [first, ...more] = notesOf(c);
    return first ? [{ c, first, more: more.length }] : [];
  });
  const calm = !need.size && !notes.length && !through.length;
  const atWork = all.filter((c) => c.chats + c.agents > 0);
  const lastOne = shown.reduce<Column | null>((a, c) => (c.last && c.last.at > (a?.last?.at ?? '') ? c : a), null);
  const most = Math.max(4, Math.floor((room.height - OVER) / PIECE));
  // What brings a hidden one back stands in sight: at the end of the stack, when there is one.
  const back = hidden.length > 0 && (
    <span className="pj-back">
      {hidden.length} hidden:{' '}
      {hidden.map((c) => (
        <button key={c.id} title={`Show ${c.name} again`} onClick={() => act.keep('show', c.id)}>
          {c.name}
        </button>
      ))}
    </span>
  );
  return (
    <Acts value={props.acts}>
    <div className="pj-box">
      <main className="pj c-page" ref={page} aria-label="All projects" data-held={held ?? undefined} onKeyDown={onKeyDown} onPointerDown={carry}>
        <header className="pj-top" data-covered={sideWidth > 0 || undefined} style={{ '--covered': `${sideWidth}px` } as React.CSSProperties}>
          {!model.offline && (
            <h1>
              {count.reads ? STILL_READING : atWorkWords(count) || 'Nobody is at work'}
              {!count.reads && atWork.length > 0 && atWork.length < all.length && ` in ${atWork.length === 1 ? atWork[0]!.name : `${atWork.length} of ${all.length} projects`}`}
            </h1>
          )}
          {notes.length > 0 && (
            <p>
              {(asking < 3 ? notes.slice(0, 3) : summed(notes)).map((x) => (
                <button key={x.id} className="c-link" data-is={x.tone} onClick={() => act.open({ kind: 'chat', id: x.id })}>
                  {x.says}
                </button>
              ))}
              {asking < 3 && notes.length > 3 && <span>and {notes.length - 3} more</span>}
            </p>
          )}
          {calm && !model.offline && !count.reads && (
            <p>{atWorkWords(count) || !lastOne?.last ? NOBODY_WAITS : `${NOBODY_WAITS}. Last answer ${whenOf(lastOne.last.at, model.now)}, in ${lastOne.name}.`}</p>
          )}
          {through.map(({ c, first, more }) => (
            <p key={c.id}>
              <button className="c-link pj-through" data-is={first.tone} onClick={() => act.open({ kind: 'chat', id: first.id })}>
                {c.name}, hidden: {first.text}
              </button>
              {more > 0 && <span>and {more} more there</span>}
            </p>
          ))}
          {(right.length > 0 || from > 0) && (
            <nav aria-label="More projects">
              {from > 0 && (
                <button onClick={() => turn(-seen)}>
                  <Icon name="back" /> {from} to the left
                </button>
              )}
              {right.length > 0 && (
                <button title={right.map((c) => c.name).join(', ')} onClick={() => turn(seen)}>
                  {right.length} more to the right{right.length <= 3 && `: ${right.map((c) => c.name).join(', ')}`} <Icon name="chevron" />
                </button>
              )}
            </nav>
          )}
        </header>
        {room.cols > 0 && (
          <div className="pj-all" data-covered={sideWidth > 0 || undefined} ref={strip} onScroll={onScroll} style={{ '--w': `${wide}px`, '--covered': `${sideWidth && Math.max(sideWidth, room.width - stack - wide)}px` } as React.CSSProperties}>
            <div className="pj-cols">
              {open.map((c) => (
                <Whole key={c.id} c={c} now={beat} most={most} short={short} older={older.includes(c.id)} opened={opened} act={act} held={held === c.id} offline={model.offline} />
              ))}
            </div>
            {folded.length > 0 && (
              <aside className="pj-folded" aria-label="Folded projects">
                {folded.map((c) => (
                  <section key={c.id} data-col={c.id} aria-label={c.name} data-is={held === c.id ? 'held' : undefined}>
                    <Head c={c} now={model.now} folded act={act} offline={model.offline} />
                    <HeadSays c={c} now={model.now} offline={model.offline} act={act} />
                  </section>
                ))}
                <button className="pj-add" onClick={() => latest.current.onNewProject()}>
                  New project
                </button>
                {back}
              </aside>
            )}
          </div>
        )}
        <footer className="pj-foot">
          {!folded.length && <button onClick={() => latest.current.onNewProject()}>New project</button>}
          {!folded.length && back}
        </footer>
      </main>
      {menu && (
        <Menu
          label={`More of ${menu.c.name}`}
          at={menu}
          onClose={(back) => {
            setMenu(null);
            if (back) page.current?.querySelector<HTMLElement>(`[data-head="${CSS.escape(menu.c.id)}"]`)?.focus();
          }}
          items={[
            { label: whole.has(menu.c.id) ? 'Fold' : 'Unfold', keys: 'F', onPick: () => act.keep(whole.has(menu.c.id) ? 'fold' : 'open', menu.c.id) },
            { label: 'Hide', keys: 'H', title: 'Hide it here and in the tabs. Its questions still show', onPick: () => act.keep('hide', menu.c.id) },
            'line',
            ...(menu.c.found ? [] : [{ label: 'New chat here', keys: 'N', onPick: () => act.chat(menu.c.id) }]), // the dialog knows only his own projects
            { label: 'Open its map', onPick: () => act.map(menu.c.id) },
          ]}
        />
      )}
      {children}
    </div>
    </Acts>
  );
}

interface Doing {
  open(t: Thing): void;
  keep(what: Act, id: Id): void;
  map(id: Id): void;
  task(projectId: Id, taskId: Id): void;
  chat(projectId: Id): void;
  older(projectId: Id): void;
  menu(c: Column, x: number, y: number): void;
}

const whenOf = (at: string, now: number) => {
  const day = dayOf(at, now, clock);
  return day === clock(at) ? `at ${day}` : day === 'Yesterday' ? `yesterday at ${clock(at)}` : `on ${day}`;
};

const sinceOf = (at: string, now: number) => dayOf(at, now, clock).replace('Yesterday', 'yesterday');

/* ---------- one project ---------- */

function Head({ c, now, folded, offline, act }: { c: Column; now: number; folded?: boolean; offline: boolean; act: Doing }) {
  const all = flat(c.pieces);
  const limits = all.filter((x) => x.is === 'limit').length;
  const words = atWorkWords(c);
  const says = offline ? 'Not known' : (c.asks.length || c.failed ? words.replace(' and ', ', ').replace(' at work', '') : words) || (limits && !c.asks.length ? `${limits === 1 ? '1 chat' : `${limits} chats`} at ${limits === 1 ? 'its' : 'their'} limit` : '');
  return (
    <header
      className="pj-head"
      onContextMenu={(e) => {
        e.preventDefault();
        act.menu(c, e.clientX, e.clientY);
      }}
    >
      <h2>
        <button data-head={c.id} title="Open its map" onClick={() => act.map(c.id)}>
          {c.name}
        </button>
      </h2>
      <div className="pj-acts">
        <button title={folded ? 'Show it as a whole column (F)' : 'Fold it to a few lines at the right (F)'} onClick={() => act.keep(folded ? 'open' : 'fold', c.id)}>
          {folded ? 'Unfold' : 'Fold'}
        </button>
        <button title="Hide it here and in the tabs. Its questions still show (H)" onClick={() => act.keep('hide', c.id)}>
          Hide
        </button>
        <button
          aria-label={`More of ${c.name}`}
          aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            act.menu(c, b.left, b.bottom + 4);
          }}
        >
          <Icon name="more" />
        </button>
      </div>
      {!folded && (
        <p>
          {c.asks.length > 0 && <b>{c.asks.length > 1 ? `${c.asks.length} chats wait for you` : `${c.asks[0]!.name} waits for you`}</b>}
          {c.failed > 0 && <b data-is="failed">{c.failed === 1 ? `${all.find((x) => x.is === 'failed')!.name} failed` : `${c.failed} failed`}</b>}
          <span title={!says && c.found && !c.rests[0] ? 'The app found it because a chat was open in its folder' : undefined}>{says || (c.asks.length || c.failed || offline ? '' : c.rests[0] ? `Quiet since ${sinceOf(c.rests[0].at, now)}` : c.found ? 'Found on this Mac' : 'Quiet')}</span>
        </p>
      )}
    </header>
  );
}

// Of one that is only a head: its question, else what failed, else what goes on there, else the last word.
function HeadSays({ c, now, offline, act }: { c: Column; now: number; offline: boolean; act: Doing }) {
  const first = firstOf(c);
  const works = atWorkWords(c);
  const last = c.last;
  if (first)
    return (
      <button className="pj-says" data-is={first.is} onClick={() => act.open({ kind: 'chat', id: first.chatId })}>
        <Said lines={2} asks={first.is === 'asks'}>
          {first.text}
        </Said>
        <small>
          {first.is === 'failed' ? <b>{first.name} failed</b> : first.name}
          {first.is === 'asks' && c.waits > 1 && `, and ${c.waits - 1} more ${c.waits === 2 ? 'needs' : 'need'} you`}
          {first.is === 'failed' && c.failed > 1 && `and ${c.failed - 1} more`}
        </small>
      </button>
    );
  if (!last) return <p className="pj-says">{works || (offline ? 'Not known' : 'Nothing yet')}</p>;
  return (
    <button className="pj-says" onClick={() => act.open({ kind: 'chat', id: last.chatId })}>
      <Said lines={2} old={!works}>
        {last.text}
      </Said>
      <small>{works || dayOf(last.at, now, clock)}</small>
    </button>
  );
}

const Whole = memo(function Whole({ c, now: beat, most, short, older, opened, held, offline, act }: { c: Column; now: number; most: number; short: readonly Id[]; older: boolean; opened: Thing | null; held: boolean; offline: boolean; act: Doing }) {
  const now = beat * 30_000;
  const [every, setEvery] = useState(false); // also the calm ones for which there is no room
  const [rest, setRest] = useState(false);
  useEffect(() => setRest(false), [older]);
  const { pieces, more } = useMemo(() => fitted(c.pieces, every ? Infinity : most), [c.pieces, every, most]);
  const fresh = c.rests.filter((r) => r.fresh || r.ready).length;
  const few = Math.max(FEW, Math.min(fresh, FEW + 2));
  const rows = c.rests.slice(0, !older ? few : rest ? undefined : SOME);
  const under = c.rests.length - rows.length;
  const way = c.asks.length ? 'asks' : c.failed ? 'failed' : undefined; // the line from him to it has its colour
  return (
    <section className="pj-col" data-col={c.id} aria-label={c.name} data-is={held ? 'held' : undefined}>
      <Head c={c} now={now} act={act} offline={offline} />
      <div className="pj-work" data-way={way} data-none={!c.pieces.length && !c.offers.length && c.rests.length > 0 ? '' : undefined}>
        {c.order && (
          <button className="pj-order" onClick={() => act.open({ kind: 'chat', id: c.order!.chatId })}>
            <small>You, {dayOf(c.order.at, now, clock)}</small>
            <span>{c.order.text}</span>
          </button>
        )}
        <Line pieces={pieces} short={short} way={way} now={now} opened={opened} act={act} />
        {(more > 0 || every) && (
          <button className="pj-more" aria-expanded={every} onClick={() => setEvery(!every)}>
            {every ? 'Show fewer' : `${more} more`}
          </button>
        )}
        {c.offers.map((t) => (
          <button key={t.taskId} className="pj-more" onClick={() => act.task(c.id, t.taskId)}>
            Suggested: {t.name}
          </button>
        ))}
        {!c.pieces.length && !c.rests.length && !c.offers.length && (
          <p className="pj-none">
            Nothing here yet.{' '}
            <button className="c-link" onClick={() => act.chat(c.id)}>
              New chat
            </button>
          </p>
        )}
      </div>
      <div className="pj-rests">
        {rows.slice(0, few).map((r) => (
          <Resting key={r.id} r={r} whole now={now} opened={opened} act={act} />
        ))}
        {c.rests.length > few ? (
          <button className="pj-count" aria-expanded={older} onClick={() => act.older(c.id)}>
            {c.rests.length} at rest <Icon name={older ? 'up' : 'down'} />
          </button>
        ) : (
          c.rests.length > 0 && <p className="pj-count">{c.rests.length} at rest</p>
        )}
        {rows.slice(few).map((r) => (
          <Resting key={r.id} r={r} now={now} opened={opened} act={act} />
        ))}
        {older && under > 0 && (
          <button className="pj-more" onClick={() => setRest(true)}>
            {under} older
          </button>
        )}
      </div>
    </section>
  );
});

const lit = (opened: Thing | null, t: Thing) => (sameThing(opened, t) ? '' : undefined);

// short: above these the talk is one line.
function Line({ pieces, short, way, now, opened, act }: { pieces: readonly Piece[]; short: readonly Id[]; way?: 'asks' | 'failed'; now: number; opened: Thing | null; act: Doing }) {
  if (!pieces.length) return null;
  return (
    <ol className="pj-line">
      {pieces.map((x) => (
        <li key={x.id} data-is={x.is} data-way={way && flat([x]).some((k) => k.is === way) ? way : undefined}>
          {x.talk && (x.talk.open && !short.includes(x.id) ? <Letters of={x.id} t={x.talk} opened={opened} act={act} /> : <Talk t={x.talk} short={short.includes(x.id)} opened={opened} act={act} />)}
          <div className="pj-row">
            <div className="pj-card" data-lit={lit(opened, { kind: 'chat', id: x.id })}>
              <PieceCard x={x} now={now} act={act} />
            </div>
            {x.agents.dots.length > 0 && !x.teams.length && <WingView chat={x.id} vendor={x.vendor} dots={x.agents.dots} act={act} />}
          </div>
          {x.teams.map((t) => {
            const thing: Thing = { kind: 'team', chatId: x.id, name: t.name, agentIds: t.agentIds };
            return (
              <button key={t.key} className="pj-team" data-lit={lit(opened, thing)} onClick={(e) => act.open(agentAt(e, x.id) ?? thing)}>
                <b>{t.name}</b> <span>{t.says}</span>
                {t.odd && <small>{t.odd}</small>}
                <i className="pj-dots" data-vendor={x.vendor ?? undefined} aria-hidden="true">
                  {t.dots.map((d) => (
                    <i key={d.id} data-agent={d.id} data-is={d.is} />
                  ))}
                </i>
              </button>
            );
          })}
          {x.others && <p className="pj-team">{x.others}</p>}
          {x.beyond && <Talk t={x.beyond} opened={opened} act={act} />}
          <Line pieces={x.kids} short={short} way={way} now={now} opened={opened} act={act} />
          {x.under && <Talk t={x.under} below opened={opened} act={act} />}
        </li>
      ))}
    </ol>
  );
}

// A card that gets lower closes in 0.3 s from the height that he sees, and what stands below glides up with it.
function useCloses(box: React.RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const cardOf = () => box.current!.firstElementChild as HTMLElement;
    let [from, h, run]: [number, number, Animation | null] = [0, cardOf().offsetHeight, null];
    const seen = new MutationObserver(() => {
      const done = run?.playState === 'running' ? (run.effect!.getComputedTiming().progress ?? 1) : 1;
      const now = run ? from + (h - from) * done : h;
      run?.cancel();
      [from, h, run] = [now, cardOf().offsetHeight, null];
      if (from - h > 24 && glide() === 'smooth') run = cardOf().animate([{ height: `${from}px` }, { height: `${h}px` }], { duration: 300, easing: 'cubic-bezier(.2,.7,.2,1)' });
    });
    seen.observe(box.current!, { childList: true, characterData: true, subtree: true });
    return () => seen.disconnect();
  }, [box]);
}

function PieceCard(props: { x: Piece; now: number; act: Doing }) {
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  useCloses(box);
  // The button that he pressed goes with the question: the keyboard stays at the card.
  useLayoutEffect(() => {
    if (inside.current && document.activeElement === document.body) box.current?.querySelector('button')?.focus({ preventScroll: true });
  });
  return (
    <div ref={box} onFocus={() => (inside.current = true)} onBlur={(e) => e.target.isConnected && document.hasFocus() && (inside.current = false)}>
      {props.x.is === 'asks' || props.x.is === 'failed' ? <Asking {...props} /> : <Plain {...props} />}
    </div>
  );
}

const NameOf = ({ x }: { x: Piece }) => (
  <>
    <Sign vendor={x.vendor} />
    <span className="c-name">{x.name}</span>
  </>
);

// Who asks him, or failed: the question with its answers, or what can be done, as on the map. Its name opens it.
function Asking({ x, now, act }: { x: Piece; now: number; act: Doing }) {
  const acts = useContext(Acts);
  // Its lines come a moment later than the page. A command is read whole at the side, where Allow stands.
  const over = !x.command && !!acts?.model.linesOf(x.id).length && overChat(acts, x.id);
  if (!over) return <Plain x={x} now={now} act={act} />;
  return (
    <div className="c-card" data-asks={x.is === 'asks' || undefined}>
      <button className="pj-name" aria-label={`${x.name}${x.about && `: ${x.about}`}, ${x.account}. ${x.is === 'asks' ? 'Waits for you' : 'Failed'}`} onClick={() => act.open({ kind: 'chat', id: x.id })}>
        <NameOf x={x} />
      </button>
      {x.about && <span className="pj-small">{x.about}</span>}
      {over}
      <Small x={x} now={now} />
    </div>
  );
}

function Plain({ x, now, act }: { x: Piece; now: number; act: Doing }) {
  return (
    <Card asks={x.is === 'asks'} label={`${x.name}${x.about && `: ${x.about}`}, ${x.account}. ${x.is === 'asks' ? 'Waits for you: ' : ''}${x.text}`} onOpen={() => act.open({ kind: 'chat', id: x.id })}>
      <span className="pj-name">
        <NameOf x={x} />
      </span>
      {x.about && <span className="pj-small">{x.about}</span>}
      {x.text && (
        <span className="pj-text" data-is={x.is}>
          <Said lines={x.is === 'asks' ? 4 : 2} asks={x.is === 'asks'} old={x.is !== 'asks'}>
            {x.text}
          </Said>
          {x.command && <span className="pj-command">{x.command}</span>}
        </span>
      )}
      <Small x={x} now={now} />
    </Card>
  );
}

function Small({ x, now }: { x: Piece; now: number }) {
  const n = x.agents.working;
  const silent = x.agents.dots.filter((d) => d.is === 'late').length; // the hollow ones
  const small = x.is === 'quiet' ? `Silent for ${lasted(now - Date.parse(x.since!))}${x.does && `. ${x.does}`}` : x.is === 'limit' ? x.next : x.is === 'waits' && x.waitsFor ? `Waits for ${x.waitsFor}` : '';
  const age = !small && x.at && now - Date.parse(x.at) >= OLD ? `${lasted(now - Date.parse(x.at))} ago` : '';
  if (!n && !small && !age && !x.place) return null;
  return (
    <span className="pj-small">
      {n > 0 && (
        <b data-vendor={x.vendor ?? undefined}>
          {n} {n === 1 ? 'agent' : 'agents'} at work{silent > 0 && `, ${silent} silent`}
        </b>
      )}
      {(small || age) && <span>{small || age}</span>}
      {x.place && <span>{small || age || n ? x.place : x.place[0]!.toUpperCase() + x.place.slice(1)}</span>}
    </span>
  );
}

function agentAt(e: React.MouseEvent, chatId: Id): Thing | null {
  const id = (e.target as Element).closest<HTMLElement>('[data-agent]')?.dataset.agent;
  return id ? { kind: 'agent', chatId, agentId: id } : null;
}

const WingView = memo(function WingView({ chat, vendor, dots, act }: { chat: Id; vendor: Piece['vendor']; dots: readonly Dot[]; act: Doing }) {
  const { w, h, dots: at, curves } = useMemo(() => wingOf(dots), [dots]);
  const press = (e: React.MouseEvent) => {
    const thing = agentAt(e, chat);
    if (thing) act.open(thing);
  };
  return (
    <svg className="pj-wing" data-vendor={vendor ?? undefined} data-many={dots.length > 30 || undefined} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" onClick={press}>
      {curves.map((c) => (
        <path key={c.id} d={c.d} data-is={c.late ? 'late' : undefined} />
      ))}
      {at.map((d) => (
        <circle key={d.id} data-agent={d.id} data-is={d.is} cx={d.x} cy={d.y} r={d.is === 'working' ? 3 : d.is === 'late' ? 2.6 : 2} />
      ))}
    </svg>
  );
});

// Two that talk just now: the line between them opens for their last words, in the colour of the one who wrote last.
function Letters({ of, t, opened, act }: { of: Id; t: TalkRow; opened: Thing | null; act: Doing }) {
  const thing: Thing = { kind: 'talk', a: t.a, b: t.b };
  const say = (l: Letter, upper: boolean, last?: boolean) => (
    <span className="pj-letter" data-side={upper ? 'upper' : 'lower'} data-last={last || undefined}>
      <small data-vendor={l.vendor ?? undefined}>
        {l.name}, {clock(l.at)}
      </small>
      <span>{l.text}</span>
    </span>
  );
  return (
    <button className="pj-letters" data-of={of} data-is={t.down ? 'down' : 'up'} data-vendor={t.by?.vendor ?? undefined} data-lit={lit(opened, thing)} title={messages(t.count)} onClick={() => act.open(thing)}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d={t.down ? 'M1 5L6 11L11 5' : 'M1 7L6 1L11 7'} />
      </svg>
      <span className="pj-loop">
        {t.before && say(t.before, !t.down)}
        {say({ ...t.by!, text: t.text, at: t.at }, t.down, true)}
      </span>
    </button>
  );
}
const messages = (n: number) => `${n} ${n === 1 ? 'message' : 'messages'}`;

// below: of the upper one of a pair, below both. short: one line, so that the question under it stays in sight.
function Talk({ t, below, short, opened, act }: { t: TalkRow; below?: boolean; short?: boolean; opened: Thing | null; act: Doing }) {
  const thing: Thing = { kind: 'talk', a: t.a, b: t.b };
  return (
    <button className="pj-talk" data-short={short || undefined} data-is={below ? 'under' : t.who ? 'beyond' : t.down ? 'down' : 'up'} data-fresh={t.fresh || undefined} data-lit={lit(opened, thing)} title={messages(t.count)} onClick={() => act.open(thing)}>
      {!t.who && (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d={t.down ? 'M6 1V11M2 7L6 11L10 7' : 'M6 11V1M2 5L6 1L10 5'} />
        </svg>
      )}
      <span>
        {t.who && <small>{t.who}</small>}
        <span>{t.text || 'They wrote to each other'}</span>
        {t.by && t.text && !short && <small>{t.count > 1 ? `${messages(t.count)}, the last from ${t.by.name}` : `From ${t.by.name}`}</small>}
      </span>
      <Time at={t.at}>{clock(t.at)}</Time>
    </button>
  );
}

// whole: with what came out of it; else its name and its day.
function Resting({ r, whole, now, opened, act }: { r: Rest; whole?: boolean; now: number; opened: Thing | null; act: Doing }) {
  const says = whole && r.text;
  return (
    <button className="pj-rest" data-whole={says ? '' : undefined} data-new={r.fresh || undefined} data-lit={lit(opened, { kind: 'chat', id: r.id })} onClick={() => act.open({ kind: 'chat', id: r.id })}>
      {says && (
        <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
          <path d="M1.5 7L5 10.5L11.5 3" />
        </svg>
      )}
      {says && <Said lines={2}>{says}</Said>}
      <span className="pj-rest-name">{r.name}</span>
      {r.ready ? <b>{r.ready}</b> : <Time at={r.at}>{dayOf(r.at, now, clock)}</Time>}
    </button>
  );
}

/* ---------- the keys, and carrying a head ---------- */

// Up and down in a column, left and right to the heads of the others. false: this key is not for it.
function walk(page: HTMLElement, from: HTMLElement, key: string): boolean {
  const cols = [...page.querySelectorAll<HTMLElement>('[data-col]')];
  const col = from.closest<HTMLElement>('[data-col]');
  const n = col ? cols.indexOf(col) : -1;
  const side = { ArrowLeft: -1, ArrowRight: 1 }[key];
  const by = { ArrowUp: -1, ArrowDown: 1 }[key];
  let to: HTMLElement | undefined | null;
  if (side) to = cols[n < 0 ? 0 : n + side]?.querySelector<HTMLElement>('[data-head]');
  else if (by && col) {
    const all = [...col.querySelectorAll<HTMLElement>('button')].filter((b) => !b.closest('.pj-acts'));
    to = all[all.indexOf(from) + by];
  } else if (by) to = cols[0]?.querySelector<HTMLElement>('[data-head]');
  to?.focus();
  return !!(side || by);
}

// A head is pulled to the place of another one, to the folded ones at the right, or from there to the columns.
function useCarry(page: React.RefObject<HTMLElement | null>, does: { hold(id: Id | null): void; over(id: Id, on: Id): void; fold(id: Id): void; unfold(id: Id): void }) {
  const now = useRef(does);
  now.current = does;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return useCallback(
    (e: React.PointerEvent) => {
      const id = (e.target as HTMLElement).dataset.head;
      if (e.button || !id) return;
      const from = [e.clientX, e.clientY] as const;
      let on = false;
      const move = (ev: PointerEvent) => {
        if (!on && Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) < 5) return;
        if (!on) now.current.hold(id);
        on = true;
        // The column it is over, once its middle would be there: so two of different widths do not change places for ever.
        const cols = [...page.current!.querySelectorAll<HTMLElement>('.pj-col')];
        const mine = cols.findIndex((c) => c.dataset.col === id);
        const over = cols.findIndex((c) => ev.clientX >= c.getBoundingClientRect().left && ev.clientX <= c.getBoundingClientRect().right);
        if (mine >= 0 && over >= 0 && over !== mine) now.current.over(id, cols[over]!.dataset.col!);
      };
      const end = (ev: PointerEvent) => {
        stop.current?.();
        if (!on) return;
        now.current.hold(null);
        const el = ev.type === 'pointerup' ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
        if (el?.closest('.pj-folded')) now.current.fold(id);
        else if (el?.closest('.pj-cols')) now.current.unfold(id);
        // The click that ends it is none.
        const none = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
        addEventListener('click', none, { capture: true, once: true });
        setTimeout(() => removeEventListener('click', none, true));
      };
      stop.current?.();
      stop.current = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', end);
        removeEventListener('pointercancel', end);
        stop.current = null;
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
    },
    [page],
  );
}
