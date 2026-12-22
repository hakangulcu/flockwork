// The new Home: him at the left with one sentence and his last order, on lines from him his chats of all projects, and at the
// right what came out. Who waits for him stands open in the middle, with the whole question and its buttons. A press opens a
// thing at the right (App shows it) and the page keeps its place. brought.ts works out what there is; here it is drawn.
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Said, Time, Who, lasted } from '../calm/parts';
import { AllowButton, RequestButton } from '../components/AllowButton';
import { QuestionCard } from '../components/chat';
import type { HomeAct } from '../components/Home';
import { ToolInput } from '../components/writePreview';
import { mergeAsks, share, type Merges } from '../home';
import type { Model } from '../model';
import { sameThing, type Thing } from '../side/thing';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { read, write } from '../state/sizes';
import { CARD_LINES, LoadLines } from '../state/transcript';
import { homeNow, layOut, piecesOf, whenOf, type HomeNow, type Out, type Piece, type Slot, type Waiting } from './brought';
import './home-new.css';

export interface HomeNewProps {
  model: Model;
  conn: Connection;
  since: string; // when he last looked
  noAccount: string | null; // why no account can run a chat
  opened: Thing | null; // what is open at the right: it stays lit
  covered: number; // the width that this takes of the page
  onOpen(thing: Thing): void;
  onMap(projectId: string): void;
  onAll(): void;
  onAct(a: HomeAct): void;
  onMerges(known: Merges): void;
  children?: ReactNode; // what lies over it: messages of the app
}

/* ---------- where he was ---------- */

// What he left by a press, a map or a chat in full size: back to the same places when he returns soon.
interface Place {
  at: number;
  since: string;
  slots: string[];
  rows: Rows | null;
  open: string | null;
  scroll: number;
  item: string;
}
let left: Place | null = null;
const SOON = 5 * 60_000;
// The lines of what came out: the keys as they stand, and the first one that he knew when he came.
type Rows = { keys: string[]; cut: string | null };

const OPENED = 'home:opened';
const MOST_OPENED = 400;
function useOpened(): [ReadonlySet<string>, (key: string) => void] {
  const [keys, setKeys] = useState<readonly string[]>(() => {
    const was = read(OPENED);
    return Array.isArray(was) ? was.filter((x) => typeof x === 'string') : [];
  });
  const add = useCallback(
    (key: string) =>
      setKeys((was) => {
        if (was.includes(key)) return was;
        const next = [...was, key].slice(-MOST_OPENED);
        write(OPENED, next);
        return next;
      }),
    [],
  );
  return [useMemo(() => new Set(keys), [keys]), add];
}

/* ---------- the page ---------- */

export function HomeNew({ model, conn, since, noAccount, opened, covered, onOpen, onMap, onAll, onAct, onMerges, children }: HomeNewProps) {
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), !model.offline, since);
  useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
  const [read, markOpened] = useOpened();

  const place = useRef<{ since: string; slots: string[] | null }>({ since: '', slots: null });
  const [came] = useState(() => (left && left.since === since && Date.now() - left.at < SOON ? left : null));
  const rows = useRef<Rows | null>(null);
  if (place.current.since !== since) {
    const back = place.current.since ? null : came;
    place.current = { since, slots: back?.slots ?? null };
    rows.current = back?.rows ?? null;
  }
  const was = useRef<HomeNow | null>(null);
  const home = useMemo(() => (was.current = share(was.current as HomeNow, homeNow(model, piecesOf(model, merges, read, new Set(place.current.slots)), since))), [model, merges, read, since]);
  const minute = Math.floor(model.now / 30_000) * 30_000;
  const laid = useMemo(() => layOut(home.pieces, place.current.slots, minute), [home, minute, since]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nothing has a place before the app knows of it.
  if (laid.slots.length) place.current.slots = laid.slots.map((x) => x.key);

  // The first that waits is open when he comes. Another one opens only by his press.
  const firstOf = () => laid.slots.flatMap((x) => x.piece?.waits ?? []).at(0)?.key ?? null;
  const [open, setOpen] = useState<string | null>(() => (came ? came.open : firstOf()));
  const order = useRef(since);
  useEffect(() => {
    if (order.current === since) return;
    order.current = since;
    setOpen(firstOf());
  }, [since]); // eslint-disable-line react-hooks/exhaustive-deps
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({}); // by the key of what waited

  const { load } = useContext(LoadLines);
  const there = home.pieces.flatMap((p) => p.waits.flatMap((w) => (w.where && !w.choices.length ? [w.card.id] : []))).join(' ');
  useEffect(() => {
    for (const id of there.split(' ').filter(Boolean)) if (!model.linesOf(id).length) load(id, { before: null, limit: CARD_LINES }).catch(() => {});
  }, [there, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const scroller = useRef<HTMLElement>(null);
  const leave = useCallback(() => {
    const item = document.activeElement?.closest<HTMLElement>('[data-item]')?.dataset.item ?? '';
    left = { at: Date.now(), since, slots: place.current.slots ?? [], rows: rows.current, open, scroll: scroller.current?.scrollTop ?? 0, item };
  }, [since, open]);
  useLayoutEffect(() => {
    if (!came || !scroller.current) return;
    scroller.current.scrollTop = came.scroll;
    if (came.item) scroller.current.querySelector<HTMLElement>(`[data-item="${CSS.escape(came.item)}"] button`)?.focus({ preventScroll: true });
  }, [came]);

  // The page is worked out again with each piece of news; a card is drawn again only when its own words change. Ages go by the minute.
  const latest = useRef({ leave, onOpen, onMap, onAll, onAct });
  latest.current = { leave, onOpen, onMap, onAll, onAct };
  const does = useMemo((): Does => {
    const leave = () => latest.current.leave();
    const act = (a: HomeAct) => latest.current.onAct(a);
    return {
      now: minute,
      opened,
      open: (thing) => {
        leave();
        latest.current.onOpen(thing);
      },
      result: (x) => {
        markOpened(x.key);
        if (x.thing.kind === 'chat') for (const chatId of x.marks) void conn.send({ type: 'mark_read', chatId }).catch(() => {});
        leave();
        latest.current.onOpen(x.thing);
      },
      map: (id) => {
        leave();
        latest.current.onMap(id);
      },
      all: () => latest.current.onAll(),
      act: (a) => {
        if (a.do === 'task') leave();
        act(a);
      },
      answer: (w, said, a) => {
        setAnswers((x) => ({ ...x, [w.key]: said }));
        act(a);
      },
    };
  }, [minute, opened, conn, markOpened]);

  const empty = !model.chats.length && !home.pieces.length;
  const box = useRef<HTMLDivElement>(null);
  const drawn = useLines(scroller, box, `${place.current.since} ${laid.slots.map((x) => x.key).join(' ')}`, since);
  const shift = useShift(scroller, box, opened, covered);

  return (
    <div className="hn-box">
      <main className="hn c-page" aria-label="Home" ref={scroller} onKeyDown={arrows}>
        <div className="hn-in" data-quiet={(!empty && !laid.slots.length) || undefined} ref={box} style={shift ? { transform: `translateX(${-shift}px)` } : undefined}>
          <svg className="hn-lines" aria-hidden="true" width={drawn.width} height={drawn.height}>
            {drawn.lines.map((l) => (
              <path key={l.key} d={l.d} data-is={l.is} />
            ))}
          </svg>
          {drawn.below && (
            <button className="hn-below" data-waits={drawn.below.waits > 0 || undefined} style={{ left: drawn.below.x, top: drawn.below.y }} onClick={() => scroller.current?.scrollBy({ top: scroller.current.clientHeight * 0.7, behavior: 'smooth' })}>
              {drawn.below.waits ? `${drawn.below.n} more, ${drawn.below.waits} ${drawn.below.waits === 1 ? 'waits' : 'wait'}` : `${drawn.below.n} more`}
            </button>
          )}
          <header className="hn-head" style={{ width: (laid.slots.length && drawn.room + 64) || undefined }}>
            <h1>{empty ? 'Nobody works for you yet.' : home.title}</h1>
            {empty ? <p>What shall be done first?</p> : home.lines.map((l) => <p key={l}>{l}</p>)}
            {noAccount && !empty && (
              <p>
                {noAccount}{' '}
                <button className="c-link" onClick={() => onAct({ do: 'setup' })}>
                  Open Settings
                </button>
              </p>
            )}
            {home.folders && !empty && <Found home={home} does={does} />}
          </header>
          <div className="hn-you" style={{ top: drawn.you, width: drawn.room || undefined }} data-item="you">
            <i aria-hidden="true">You</i>
            {home.order && (
              <button title={home.order.text} onClick={() => does.open({ kind: 'chat', id: home.order!.chatId })}>
                <span>You, {whenOf(home.order.at, model.now)}</span>
                <Said lines={3}>{home.order.text}</Said>
              </button>
            )}
          </div>
          {empty ? (
            <First noAccount={noAccount} chooses={!!model.app.setup && !model.app.setup.completedAt} top={drawn.top} does={does} />
          ) : (
            <section className="hn-chats" aria-label="Your chats" style={{ paddingTop: drawn.top }}>
              {laid.slots.map((x) => (
                <SlotCard key={x.key} piece={x.piece} out={x.out} open={open} onWide={setOpen} answers={answers} does={does} />
              ))}
            </section>
          )}
          {!empty && <CameOut was={rows} out={laid.out} older={laid.older} top={drawn.out} does={does} />}
        </div>
      </main>
      {children}
    </div>
  );
}

interface Does {
  now: number;
  opened: Thing | null;
  open(thing: Thing): void;
  result(x: Out): void;
  map(projectId: string): void;
  all(): void;
  act(a: HomeAct): void;
  answer(w: Waiting, said: string, a: HomeAct): void;
}

// The arrow keys go through the things, from one to the next.
function arrows(e: React.KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const at = e.target as HTMLElement;
  if (!by || e.defaultPrevented || e.metaKey || e.altKey || at.closest('input,textarea,select')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-item]')];
  const i = all.findIndex((x) => x.contains(at));
  const next = all[i < 0 ? (by > 0 ? 0 : all.length - 1) : i + by];
  if (!next) return;
  e.preventDefault();
  next.querySelector<HTMLElement>('button')?.focus();
}

/* ---------- the lines, and the places that depend on sizes ---------- */

interface Drawn {
  width: number;
  height: number;
  room: number; // for his order, on the line before it parts
  you: number; // where he stands: at the height of what he reads first
  top: number; // over the chats, so that a few of them stand in the middle. It holds while he is there: nobody moves
  out: number; // the same over what came out
  lines: { key: string; d: string; is: string }[];
  below: { n: number; waits: number; x: number; y: number } | null; // chats under the edge of the window: one line for all of them
}
const NONE: Drawn = { width: 0, height: 0, room: 0, you: 0, top: 0, out: 0, lines: [], below: null };
const DISC = 56;
const LEAST = 32; // over the first card

function useLines(scroller: React.RefObject<HTMLElement | null>, box: React.RefObject<HTMLDivElement | null>, keys: string, since: string): Drawn {
  const [drawn, setDrawn] = useState(NONE);
  const fixed = useRef({ of: '', top: LEAST, out: LEAST });
  const measure = useCallback(() => {
    const [view, el] = [scroller.current, box.current];
    if (!view || !el) return;
    const all = el.getBoundingClientRect();
    const col = el.querySelector<HTMLElement>('.hn-chats');
    const came = el.querySelector<HTMLElement>('.hn-out');
    const cards = [...el.querySelectorAll<HTMLElement>('.hn-chats>.hn-card')];
    const beside = getComputedStyle(el).display === 'grid';
    const room = view.clientHeight;
    const of = `${since} ${view.clientWidth} ${room} ${cards.length > 0} ${beside}`;
    if (fixed.current.of !== of) {
      const middle = (x: HTMLElement | null) => {
        const last = x?.lastElementChild as HTMLElement | null | undefined;
        const first = x?.firstElementChild as HTMLElement | null | undefined;
        return x && first && last ? Math.max(LEAST, Math.floor((room - (last.offsetTop + last.offsetHeight - first.offsetTop)) / 2)) : LEAST;
      };
      fixed.current = { of, top: middle(col), out: middle(came) };
    }
    const { top, out } = fixed.current;
    const y = (x: HTMLElement) => x.getBoundingClientRect().top - all.top;
    const moved = top - (col ? parseFloat(getComputedStyle(col).paddingTop) || 0 : 0); // the padding that this very measure changes
    const main = cards.find((x) => x.dataset.is === 'waits' || x.dataset.is === 'big') ?? null;
    const mid = (x: HTMLElement) => y(x) + moved + Math.min(x.offsetHeight / 2, 150);
    const head = el.querySelector<HTMLElement>('.hn-head');
    const least = (head ? head.offsetTop + head.offsetHeight : 0) + 120;
    const at = main ? mid(main) : cards.length ? (mid(cards[0]!) + mid(cards.at(-1)!)) / 2 : room / 2;
    const you = Math.round(Math.max(least, beside ? Math.min(at, main ? at : room - 160) : least));
    const x0 = 32 + DISC;
    const x1 = (cards.length ? col : came)?.offsetLeft ?? 0;
    const turn = x1 - 88;
    const edge = view.scrollTop + room;
    const tied = beside ? cards.filter((x) => x.dataset.line) : [];
    const under = tied.filter((x) => mid(x) > edge - 24);
    const some = under.length > 1 ? under : [];
    const lines = beside
      ? tied.filter((x) => !some.includes(x)).map((x) => {
          const to = Math.round(mid(x));
          return { key: x.dataset.item!, is: x.dataset.line!, d: Math.abs(to - you) < 2 ? `M${x0} ${you}H${x1}` : `M${x0} ${you}H${turn}C${turn + 50} ${you} ${turn + 38} ${to} ${x1} ${to}` };
        })
      : [];
    const waits = some.filter((x) => x.dataset.is === 'waits').length;
    const below = some.length ? { n: some.length, waits, x: turn + 19, y: edge - 20 } : null;
    if (below && below.y - 60 > you) lines.push({ key: 'below', is: waits ? 'waits' : 'works', d: `M${x0} ${you}H${turn}C${turn + 14} ${you} ${below.x} ${you + 16} ${below.x} ${you + 60}V${below.y - 14}` });
    lines.sort((a, b) => Number(a.is === 'waits') - Number(b.is === 'waits')); // his line lies on top
    const next: Drawn = { width: Math.ceil(all.width), height: el.scrollHeight, room: beside ? x1 - 88 - 32 : 0, you, top, out, lines, below };
    setDrawn((d) => share(d, next));
  }, [scroller, box, since]);
  useLayoutEffect(measure, [measure, keys]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !scroller.current) return;
    const ro = new ResizeObserver(measure);
    ro.observe(scroller.current);
    for (const x of el.querySelectorAll('.hn-head,.hn-card,.hn-out')) ro.observe(x);
    const view = scroller.current;
    view.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      view.removeEventListener('scroll', measure);
    };
  }, [measure, keys, box, scroller]);
  return drawn;
}

// What he pressed stays in view beside what it opened: the page slides, as the map does, and nothing on it changes.
function useShift(scroller: React.RefObject<HTMLElement | null>, box: React.RefObject<HTMLDivElement | null>, opened: Thing | null, covered: number): number {
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const lit = covered ? box.current?.querySelector<HTMLElement>('[data-lit]') : null;
    if (!lit || !scroller.current) return void (covered || setShift(0));
    const right = lit.getBoundingClientRect().right - box.current!.getBoundingClientRect().left;
    setShift((was) => Math.max(was, Math.ceil(right + 24 - (scroller.current!.clientWidth - covered)), 0));
  }, [scroller, box, opened, covered]);
  return shift;
}

/* ---------- a chat ---------- */

const SlotCard = memo(function SlotCard({ piece: p, out, open, onWide, answers, does }: Pick<Slot, 'piece' | 'out'> & { open: string | null; onWide(key: string): void; answers: Readonly<Record<string, string>>; does: Does }) {
  if (out) return <Big x={out} does={does} />;
  if (!p) return null;
  if (p.waits.length) return p.waits.map((w) => <Asks key={w.key} p={p} w={w} wide={open === w.key} onWide={() => onWide(w.key)} answers={answers} does={does} />);
  return <Works p={p} answers={answers} does={does} />;
});

function Head({ p, does, end }: { p: Piece; does: Does; end: ReactNode }) {
  return (
    <div className="hn-top">
      <Who vendor={p.vendor}>{p.account}</Who>
      <ProjectName id={p.project.id} name={p.project.name} does={does} />
      <span className="hn-end">{end}</span>
    </div>
  );
}
const ProjectName = ({ id, name, does }: { id: string; name: string; does: Does }) =>
  name ? (
    <button className="hn-project" title={`The map of ${name}`} onClick={() => does.map(id)}>
      {name}
    </button>
  ) : null;

const Review = ({ ready, does }: { ready: Out['ready']; does: Does }) =>
  ready && (
    <button className="c-link hn-more" onClick={() => does.act({ do: 'task', taskId: ready.taskId, projectId: ready.projectId })}>
      Ready to {ready.push ? 'push' : 'merge'}: review it
    </button>
  );

// At work, or its work ended while he is here: then its result stands in the same place.
function Works({ p, answers, does }: { p: Piece; answers: Readonly<Record<string, string>>; does: Does }) {
  const thing: Thing = p.out?.thing ?? { kind: 'chat', id: p.chatId };
  const said = Object.entries(answers).findLast(([key]) => p.key === key.split(':')[0] || p.chatId === key.split(':')[0])?.[1];
  return (
    <article className="hn-card" data-item={p.key} data-is={p.is} data-line={p.is === 'works' ? 'works' : undefined} data-lit={sameThing(thing, does.opened) || undefined}>
      <Head p={p} does={does} end={p.saysAt && (p.out ? <Time at={p.out.at}>{whenOf(p.out.at, does.now)}</Time> : <Time at={p.saysAt}>{ageOf(p.saysAt, does.now)}</Time>)} />
      <button className="hn-open" onClick={() => (p.out ? does.result(p.out) : does.open(thing))}>
        <span className="c-name">{p.name}</span>
      </button>
      {said && <p className="hn-said">You said: {said}</p>}
      <div className="hn-words" title={p.says}>
        {p.out && <Mark is={p.out.is} />}
        <Said lines={2} old={p.old && !p.out}>
          {p.out ? p.out.text : p.says}
        </Said>
      </div>
      {p.leads && <p className="hn-small">{p.leads}</p>}
      <Review ready={p.ready} does={does} />
    </article>
  );
}

const ageOf = (at: string, now: number) => (now - Date.parse(at) < 60_000 ? 'Now' : `${lasted(now - Date.parse(at))} ago`);

// Nobody waits: what came last stands where a question would.
function Big({ x, does }: { x: Out; does: Does }) {
  return (
    <article className="hn-card hn-big" data-item={`out:${x.key}`} data-is="big" data-line="came" data-lit={sameThing(x.thing, does.opened) || undefined}>
      <div className="hn-top">
        <span className="hn-small">The newest result</span>
        <span className="hn-end">
          <Time at={x.at}>{whenOf(x.at, does.now)}</Time>
        </span>
      </div>
      <button className="hn-open" onClick={() => does.result(x)}>
        <Mark is={x.is} />
        <span>{x.text}</span>
      </button>
      <p className="hn-small">{[x.name, x.by, x.project].filter(Boolean).join(' · ')}</p>
      <Review ready={x.ready} does={does} />
    </article>
  );
}

/* ---------- who waits for him ---------- */

function Asks({ p, w, wide, onWide, answers, does }: { p: Piece; w: Waiting; wide: boolean; onWide(): void; answers: Readonly<Record<string, string>>; does: Does }) {
  const { card } = w;
  const chat: Thing = { kind: 'chat', id: card.id };
  const said = answers[w.key]; // sent, and the chat has not taken it yet
  const answered = Object.keys(answers).length;
  // A question says itself what it is.
  const what = card.kind === 'question' ? w.who && `${w.who} asks` : w.who ? `${w.who} ${card.word[0]!.toLowerCase()}${card.word.slice(1)}` : card.word;
  return (
    <article className="hn-card hn-asks" data-item={w.key} data-is="waits" data-line={w.failed ? 'failed' : 'waits'} data-failed={w.failed || undefined} data-wide={wide || undefined} data-lit={sameThing(chat, does.opened) || undefined}>
      <Head p={p} does={does} end={w.at && <Time at={w.at}>{ageOf(w.at, does.now)}</Time>} />
      <button className="hn-open" onClick={() => does.open(chat)}>
        <span className="c-name">{p.name}</span>
      </button>
      {what && <p className="hn-what">{what}</p>}
      {wide && w.since && <p className="hn-since">{w.since}</p>}
      <Ask key={`${wide} ${answered}`} w={w} wide={wide} does={does} />
      {card.waits && <p className="hn-small">{card.waits}</p>}
      {said ? (
        <p className="hn-said">You said: {said}</p>
      ) : (
        !wide && (card.ask || card.pending) && (
          <button className="c-link hn-more" onClick={onWide}>
            {card.pending ? 'Read it and answer' : 'Answer'}
          </button>
        )
      )}
    </article>
  );
}

// The whole question and the way to answer it. Allow stands only beside a command that can be read to its end.
function Ask({ w, wide, does }: { w: Waiting; wide: boolean; does: Does }) {
  const { card, question } = w;
  const { ask, pending } = card;
  if (ask && wide)
    return (
      <div className="hn-ask">
        <QuestionCard id={`${card.id}:${ask.requestId}`} questions={ask.questions} raw={ask.raw} onAnswer={(answers) => does.answer(w, answers ? Object.values(answers).join(', ') : 'Go on without an answer', { do: 'answer', chatId: card.id, requestId: ask.requestId, answers })} />
      </div>
    );
  if (pending) {
    const key = `${card.id}:${pending.requestId}`;
    if (!wide) return <p className="hn-command">{question}</p>;
    return (
      <div className="hn-ask">
        <ToolInput tool={pending.tool} input={pending.input} all />
        {w.folder && <p className="hn-small">in {w.folder}</p>}
        <div className="hn-buttons">
          <AllowButton requestKey={key} onAllow={() => does.answer(w, 'Allow', { do: 'allow', chatId: card.id, requestId: pending.requestId })} />
          <RequestButton requestKey={key} onPress={() => does.answer(w, 'Deny', { do: 'deny', chatId: card.id, requestId: pending.requestId })}>
            Deny
          </RequestButton>
        </div>
      </div>
    );
  }
  const name = card.name;
  const chat: Thing = { kind: 'chat', id: card.id };
  return (
    <>
      {w.choices.length > 1 ? (
        w.choices.map((q) => <Choices key={q.question} q={q} />)
      ) : (
        <>
          <p className="hn-question">{question}</p>
          {w.choices[0] && <Choices q={{ ...w.choices[0], question: '' }} />}
        </>
      )}
      {w.where && <p className="hn-small">It waits in {w.where}. Answer it there.</p>}
      {(card.can || card.move || !(w.where || ask)) && (
        <div className="hn-buttons">
          {card.move && (
            <RequestButton requestKey={`${card.id}:move:${card.move.id}`} kind="filled" onPress={() => does.act({ do: 'move', chatId: card.id, accountId: card.move!.id, to: card.move!.name, name })}>
              Move to {card.move.name}
            </RequestButton>
          )}
          {card.can === 'restart' && (
            <RequestButton requestKey={`${card.id}:restart`} kind="filled" title="Starts its CLI again. The chat keeps what it knew." onPress={() => does.act({ do: 'restart', chatId: card.id, name })}>
              Restart
            </RequestButton>
          )}
          {card.can === 'stop' && (
            <RequestButton requestKey={`${card.id}:stop`} title="Ends its turn and stops it. It goes on when you write to it." onPress={() => does.act({ do: 'stop', chatId: card.id, name })}>
              Stop
            </RequestButton>
          )}
          {!card.can && !card.move && (
            <button className="c-link" onClick={() => does.open(chat)}>
              {card.kind === 'question' ? 'Write the answer' : 'Open the chat'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

const Choices = ({ q }: { q: Waiting['choices'][number] }) => (
  <>
    {q.question && <p className="hn-question">{q.question}</p>}
    <ol className="hn-choices">
      {q.options.map((o) => (
        <li key={o.label}>
          {o.label}
          {o.description && <small>{o.description}</small>}
        </li>
      ))}
    </ol>
  </>
);

/* ---------- what came out ---------- */

const MARKS = { came: 'M1.5 6.5L5 10L11 2.5', failed: 'M2 2L10 10M10 2L2 10', stopped: 'M2 6H10' };
const Mark = ({ is }: { is: Out['is'] }) => (
  <svg className="hn-mark" data-is={is} viewBox="0 0 12 12" width="12" height="12" role="img" aria-label={{ came: 'Result', failed: 'Failed', stopped: 'Stopped' }[is]}>
    <path d={MARKS[is]} />
  </svg>
);

// A line keeps its place while he is there, also once he has read it. What comes meanwhile stands on top, but not while he points
// at one of them: then the head counts it.
export function rowsOf(was: Rows | null, out: readonly Out[], held: boolean): { rows: Out[]; more: number; now: Rows } {
  if (!was) return { rows: [...out], more: 0, now: { keys: out.map((x) => x.key), cut: out[0]?.isNew ? (out.find((x) => !x.isNew && x.is !== 'stopped')?.key ?? null) : null } };
  const by = new Map(out.map((x) => [x.key, x]));
  const fresh = out.filter((x) => !was.keys.includes(x.key));
  const rows = [...(held ? [] : fresh), ...was.keys.flatMap((key) => by.get(key) ?? [])];
  return { rows, more: held ? fresh.length : 0, now: { keys: rows.map((x) => x.key), cut: was.cut } };
}

const CameOut = memo(function CameOut({ was, out, older, top, does }: { was: React.RefObject<Rows | null>; out: Out[]; older: number; top: number; does: Does }) {
  const [held, setHeld] = useState(false);
  const { rows, more, now } = rowsOf(was.current, out, held);
  useLayoutEffect(() => {
    if (now.keys.length) was.current = now;
  });
  if (!rows.length && !older) return <section className="hn-out" aria-label="Came out" />;
  return (
    <section className="hn-out" aria-label="Came out" style={{ paddingTop: top }} onMouseMove={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
      <h2>
        Came out {more > 0 && <small>{more} more came</small>}
      </h2>
      <ul>
        {rows.map((x) => (
          <li key={x.key} className={x.key === now.cut ? 'hn-row hn-cut' : 'hn-row'} data-item={`row:${x.key}`} data-is={x.is} data-new={x.isNew || undefined} data-lit={sameThing(x.thing, does.opened) || undefined}>
            <Mark is={x.is} />
            <div>
              <button className="hn-open" title={x.text} onClick={() => does.result(x)}>
                <Said lines={x.isNew ? 3 : 1}>{x.text}</Said>
              </button>
              <p className="hn-small">
                <span>{[x.name, x.by, x.project].filter(Boolean).join(' · ')}</span>
                <Time at={x.at}>{whenOf(x.at, does.now)}</Time>
              </p>
              <Review ready={x.ready} does={does} />
            </div>
          </li>
        ))}
      </ul>
      {older > 0 && (
        <button className="c-link hn-more" onClick={does.all}>
          {older} older {older === 1 ? 'one is' : 'ones are'} in All projects
        </button>
      )}
    </section>
  );
});

/* ---------- the first start ---------- */

function First({ noAccount, chooses, top, does }: { noAccount: string | null; chooses: boolean; top: number; does: Does }) {
  const [text, setText] = useState('');
  const start = () => {
    if (text.trim()) sessionStorage.setItem('newchat:msg', JSON.stringify(text.trim())); // the dialog has it, and asks for the folder
    does.act({ do: 'new_chat' });
  };
  return (
    <section className="hn-chats hn-first" style={{ paddingTop: top }}>
      <article className="hn-card" data-item="first" data-line="came">
        {noAccount ? (
          <>
            <p>{noAccount}</p>
            <div className="hn-buttons">
              <button className="hn-go" onClick={() => does.act({ do: 'setup' })}>
                Open Settings
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea
              aria-label="What shall be done first?"
              placeholder="Write it here"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                start();
              }}
            />
            <div className="hn-buttons">
              <button className="hn-go" onClick={start}>
                Choose the folder
              </button>
              {chooses && (
                <button className="c-link" onClick={() => does.act({ do: 'guide' })}>
                  Set up accounts
                </button>
              )}
            </div>
          </>
        )}
      </article>
      <p className="hn-small">A chat that you start in a terminal shows here by itself.</p>
    </section>
  );
}

// He has no project of his own yet: the chats that the app found are only read.
function Found({ home, does }: { home: HomeNow; does: Does }) {
  const n = home.folders!.reduce((sum, f) => sum + f.chats.length, 0);
  const [first] = home.folders!;
  if (!first) return null;
  return (
    <p>
      {n === 1 ? 'One chat is' : `${n} chats are`} open on this Mac outside the app. It only reads {n === 1 ? 'it' : 'them'}.{' '}
      <button className="c-link" onClick={() => does.act({ do: 'project', project: first.project })}>
        Make {first.project.name} a project
      </button>
    </p>
  );
}
