// The new Home: at the left who needs him and what is at work, in the middle what is new, at the right what is from before. A press
// opens a thing at the right (App shows it) and moves nothing here. brought.ts works out what there is, places.ts where each of
// it stands and how the lists keep still; here it is placed and drawn.
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import type { Id, Project } from '../../shared/protocol';
import { SILENT } from '../../shared/says';
import { cutTo } from '../../shared/text';
import { USED_UP } from '../accountWords';
import { BothDoing } from '../both/acts';
import { JobRows, JobsFold } from '../calm/jobRows';
import { opensJob } from '../calm/jobs';
import { widthsOf } from '../calm/widths';
import type { HomeAct } from '../components/Home';
import { mergeAsks, share, type Merges } from '../home';
import type { Model } from '../model';
import { LET_GO_ON, letGoOn } from '../night';
import { looksIn, sameThing, type Thing } from '../side/thing';
import type { Connection } from '../state/client';
import { useDraft } from '../state/drafts';
import { useSession } from '../state/session';
import { useMerges } from '../state/merges';
import { MOST_OPENED, OPENED, onLookOpened, openedLooks, openedOnHome } from '../state/opened';
import { sawFailed } from '../state/seen';
import { write } from '../state/sizes';
import { CARD_LINES, LoadLines } from '../state/transcript';
import { MostReady } from '../switches/ways';
import { homeNow, piecesOf, restarts, type Answer, type HomeNow } from './brought';
import { LaneRow } from './Lane';
import { looksOnHome, pageOf } from './looks';
import { NOTICED, besideRows, openedAs, type Noticed } from './noticed';
import { heldRows, holds, lanesOf, nextSpot, placesOf, rowsOf, saysOfChecks, type EndedRow, type Lanes, type PieceRow, type Places, type ResultRow } from './places';
import { awayFromHome, useAway, useVisit, type Visit } from './visit';
import { EndedLine, NoticedLine, PieceLine, ResultLine, opensAt, type Does } from './rows';
import './home-new.css';

export interface HomeNewProps {
  model: Model;
  conn: Connection;
  since: string; // when he last looked
  noAccount: string | null; // why no account can run a chat
  opened: Thing | null; // what is open at the right: it stays lit
  covered: number; // the width that this takes of the page
  side: number; // the width that it has as he left it, also while nothing is open
  onOpen(thing: Thing): void;
  onMap(projectId: string): void;
  onAll(): void;
  onAct(a: HomeAct): void | Promise<boolean>; // of an answer: whether the engine took it
  onMerges(known: Merges): void;
  starting?: ReadonlySet<Id>; // suggested tasks that he started, until the engine answers
  children?: ReactNode; // what lies over it: messages of the app
}

/* ---------- what is kept ---------- */

function useOpened(): [ReadonlySet<string>, (key: string) => void] {
  const [keys, setKeys] = useState(openedOnHome);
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

// Where he was, when he left by a press: a map, or a chat in full size.
let left: { at: number; since: string; scroll: number; item: string } | null = null;
const SOON = 5 * 60_000;
const SETTLED = 8000; // ms after the window opened: the app still reads which chats there are, and until he moves here the lists follow; who asks keeps his place from the first

/* ---------- the page ---------- */

interface Kept {
  visit: Visit;
  lanes: Lanes;
  ended: EndedRow[];
  rows: ResultRow[];
  noticed: Noticed[];
  work: PieceRow[];
  limit: PieceRow[];
  silent: PieceRow[];
}
const MOST = 12; // new results
const LOOKS = 60_000; // a pointer that has not moved for so long lies there, but nobody looks
const reallyAt = (words: Pick<Answer, 'text'>): Answer => ({ ...words, at: Date.now() });

export function HomeNew({ model, conn, since, noAccount, opened, covered, side, onOpen, onMap, onAll, onAct, onMerges, starting, children }: HomeNewProps) {
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), !model.offline, since);
  useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
  const [seen, markOpened] = useOpened();
  const away = useAway();
  const visit = useVisit(since, seen, model.now);
  const [, look] = useReducer((n: number) => n + 1, 0);
  const [answers, setAnswers] = useState<Readonly<Record<string, Answer>>>({}); // by the key of the request
  const [allNew, setAllNew] = useState(false);
  const [allNoticed, setAllNoticed] = useState(false);

  const [jobsOpen, setJobsOpen] = useSession<Record<string, boolean>>('jobs:lanes', {}); // the lanes whose jobs he opened below them

  const scroller = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1440);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => el.clientWidth && setWidth(el.clientWidth); // none while a chat in full size covers it
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* what there is, and where it stands */
  const touched = useRef(false);
  const touch = () => void (touched.current = true);
  const kept = useRef<Kept | null>(null);
  const settles = !touched.current && performance.now() < SETTLED;
  const before = kept.current?.visit === visit && !settles ? kept.current : null; // read here, and written below: React can call this once more
  const [onLeft, onList, onNoticed] = [useRef(false), useRef(false), useRef(false)]; // he points at what needs him, at the new results, or at what the app noticed
  const [leftAt, movedAt, onRows] = [useRef(0), useRef(0), useRef(false)]; // when he went from the left column, when he last moved there, and if that was at a row below the lanes

  const was = useRef<{ home?: HomeNow; places?: Places; laned?: string }>({});
  const home = useMemo(() => (was.current.home = share(was.current.home as HomeNow, homeNow(model, piecesOf(model, merges, seen), since, visit.opened, away))), [model, merges, seen, since, visit, away]);
  const waits = home.pieces.flatMap((p) => p.waits.map((w) => ({ p, w }))).sort((a, b) => a.w.turn - b.w.turn);
  const lanes = lanesOf(kept.current?.visit === visit ? kept.current.lanes : null, waits, { at: Date.now(), held: onLeft.current, left: leftAt.current, rowsUntil: onRows.current ? movedAt.current + LOOKS : undefined });
  const laned = lanes.all.map((l) => l.p.key).join(' ');

  const openedOnes = useSyncExternalStore(onLookOpened, openedLooks, openedLooks);
  const openLooks = useMemo(() => looksIn(opened), [opened]);
  const heard = useMemo(() => new Set([...openedOnes, ...openLooks]), [openedOnes, openLooks]);
  const looks = useMemo(() => looksOnHome(model, visit.looks, openLooks), [model, visit, openLooks]);
  const places = useMemo(
    () => (was.current.places = share(was.current.places as Places, placesOf(model, { pieces: home.pieces, ended: home.ended, looks, heard, laned: new Set(laned.split(' ').filter(Boolean)), stand: before?.rows ?? [] }))),
    [model, home, looks, heard, laned], // eslint-disable-line react-hooks/exhaustive-deps -- what stood there goes with what is known now
  );
  const { rows } = rowsOf(before?.rows ?? null, places.results, onList.current);
  const toNotice = besideRows(home.noticed, saysOfChecks(places));
  const notes = onNoticed.current && before ? rowsOf(before.noticed, toNotice, true).rows : toNotice;
  const at = (key: string) => before?.work.findIndex((r) => r.key === key) ?? -1;
  const looksThere = onLeft.current && Date.now() - movedAt.current < LOOKS;
  const ended = heldRows(before?.ended ?? null, places.ended, looksThere);
  const work = heldRows(before?.work ?? null, [...places.work].sort((a, b) => (at(a.key) + 1 || Infinity) - (at(b.key) + 1 || Infinity) || 0), looksThere); // who begins comes in below the others
  const limit = heldRows(before?.limit ?? null, places.limit, looksThere);
  const silent = heldRows(before?.silent ?? null, places.silent, looksThere);
  useLayoutEffect(() => {
    kept.current = { visit, lanes, ended: ended.map((r) => r.row), rows: share(kept.current?.rows ?? [], rows), noticed: notes, work: work.map((r) => r.row), limit: limit.map((r) => r.row), silent: silent.map((r) => r.row) };
    if (lanes.next === null) return;
    const timer = setTimeout(look, Math.max(50, lanes.next - Date.now() + 20));
    return () => clearTimeout(timer);
  });

  /* the lines of chats outside the app: what they ask stands there */
  const { load } = useContext(LoadLines);
  const there = waits.flatMap(({ w }) => (w.card && w.where && !w.choices.length ? [w.card.id] : [])).join(' ');
  useEffect(() => {
    for (const id of there.split(' ').filter(Boolean)) if (!model.linesOf(id).length) load(id, { before: null, limit: CARD_LINES }).catch(() => {});
  }, [there, load]); // eslint-disable-line react-hooks/exhaustive-deps

  /* away and back */
  const [came] = useState(() => (left && left.since === since && Date.now() - left.at < SOON ? left : null));
  const leave = () => {
    touch();
    left = { at: Date.now(), since, scroll: scroller.current?.scrollTop ?? 0, item: document.activeElement?.closest<HTMLElement>('[data-item]')?.dataset.item ?? '' };
  };
  useLayoutEffect(() => {
    if (!came || !scroller.current) return;
    scroller.current.scrollTop = came.scroll;
    if (came.item) scroller.current.querySelector<HTMLElement>(`[data-item="${CSS.escape(came.item)}"] .cw-name`)?.focus({ preventScroll: true });
  }, [came]);

  /* what he does */
  const goBoth = useContext(BothDoing);
  const said = (key: string, words: Pick<Answer, 'text' | 'is'>) => setAnswers((all) => ({ ...all, [key]: reallyAt(words) }));
  const now: Omit<Does, 'now'> = {
    open: (thing) => {
      leave();
      onOpen(thing);
    },
    job: (j) => now.open(opensJob(model, j)),
    result: ({ key, out, looks: [first], taskId, project }) => {
      if (!out) return first ? now.looks([first]) : now.act({ do: 'task', taskId: taskId!, projectId: project.id });
      markOpened(key);
      if (out.thing.kind === 'chat' || out.thing.kind === 'pair') for (const chatId of out.marks) void conn.send({ type: 'mark_read', chatId }).catch(() => {});
      now.open(out.thing);
    },
    looks: (all) => now.open(pageOf(all)),
    noticed: (x) => {
      markOpened(openedAs(x));
      now.open(x.thing);
    },
    away: awayFromHome,
    known: ({ chatId, ids }) => ids.forEach((finding) => void conn.send({ type: 'watched_known', chatId, finding }).catch(() => {})),
    map: (id) => {
      leave();
      onMap(id);
    },
    all: onAll,
    act: (a, words) => {
      if (a.do === 'task') leave();
      if (words) said(words.key, words);
      void onAct(a);
    },
    // The words of it stand there once it arrived. When it did not, App says why and the request stands as it was.
    answer: async (w, text, a) => {
      const ok = (await onAct(a)) !== false;
      if (ok) said(w.key, { text });
      return ok;
    },
    both: async (w, ...x) => {
      const ok = await goBoth.go(...x);
      if (ok) said(w.key, { text: 'You let both be built' });
      return ok;
    },
    restart: (w, a) => {
      said(w.key, { text: 'You restarted it', is: 'restart' });
      void onAct(a);
    },
    saw: (w) => {
      const c = model.chat(w.chat);
      if (!c) return;
      said(w.key, { text: 'Seen' });
      sawFailed(c);
      void conn.send({ type: 'mark_read', chatId: c.id }).catch(() => {});
    },
    seen: (x) => void conn.send({ type: 'close_need', chatId: x.chatId, needId: x.id }).catch(() => {}),
  };
  // The page is worked out again with each piece of news; a row is drawn again only when its own words change, or a time does.
  const latest = useRef(now);
  latest.current = now;
  const minute = Math.floor(model.now / 30_000) * 30_000;
  const does = useMemo<Does>(() => {
    const names = Object.keys(latest.current) as (keyof typeof now)[];
    return { now: minute, ...Object.fromEntries(names.map((name) => [name, (...x: unknown[]) => (latest.current[name] as (...y: unknown[]) => unknown)(...x)])) } as unknown as Does;
  }, [minute]);

  /* how wide, and what stands still */
  const empty = !model.chats.length && !home.pieces.length;
  const { columns, first, last, gap, under } = widthsOf(width, side, covered);
  const { down, up } = useStandsStill(scroller, box, `${visit.came} ${settles} ${columns} ${first}`, onLeft);
  useBack(scroller, covered > 0, under || columns === 1);
  const heights = useHeights(box, first);

  const chooses = !noAccount && !!model.app.setup && !model.app.setup.completedAt; // he has not said yet what his accounts share
  const lit = (thing: Thing) => sameThing(thing, opened);
  const job = opened?.kind === 'job' ? opened.key : null;
  const news = places.results.filter((r) => r.isNew).length;
  const shown = allNew ? rows : rows.slice(0, MOST);
  const noticed = allNoticed ? notes : notes.slice(0, NOTICED);
  const isBefore = toNotice.length + places.earlier.length + places.older > 0;

  return (
    <div className="hn-box">
      <main className="hn c-page" aria-label="Home" ref={scroller} onKeyDown={(e) => (touch(), arrows(e))} onPointerMove={touch} onPointerDown={touch} onWheel={touch}>
        <div className="hn-in" data-columns={columns} data-under={under || undefined} ref={box} style={{ gridTemplateColumns: columns === 1 || under ? `${first}px` : columns === 2 ? `${first}px ${first}px` : `${first}px ${first}px ${last}px`, columnGap: gap }}>
          <div
            className="hn-first"
            onMouseMove={(e) => {
              const row = (e.target as Element).closest('[data-item]');
              onLeft.current = true;
              onRows.current = !!row && !row.closest('.hn-lanes');
              movedAt.current = Date.now();
            }}
            onMouseLeave={() => {
              onLeft.current = onRows.current = false;
              leftAt.current = Date.now();
              look();
            }}
          >
            <section className="hn-needs" aria-label="What needs you">
              <header className="hn-head">
                <h1 data-asks={home.asks || undefined}>{empty && !model.app.readsOpenChats ? 'Nobody works for you yet' : home.title}</h1>
                {empty ? <p>What should be done first?</p> : home.lines.map((l) => <p key={l}>{l}</p>)}
                {home.night && (
                  <p>
                    {home.night}{' '}
                    <button type="button" className="c-link" onClick={() => onAct({ do: 'night_off' })}>
                      Turn it off
                    </button>
                  </p>
                )}
                {noAccount && !empty && (
                  <p>
                    {noAccount}{' '}
                    <button type="button" className="c-link" onClick={() => onAct({ do: 'setup' })}>
                      Open Settings
                    </button>
                  </p>
                )}
                {home.folders && !empty && <Found home={home} does={does} />}
              </header>
              {empty && <First noAccount={noAccount} chooses={chooses} projects={model.ownProjects} does={does} />}
              {lanes.all.length > 0 && (
                <ul className="hn-lanes" style={{ marginTop: down || undefined }}>
                  {lanes.all.map(({ key, p, w, over }, i) => {
                    const words = answers[key] ?? (over !== null && w.chat && letGoOn(model, w.chat) ? { text: LET_GO_ON.replace(/\.$/, ''), at: over } : null);
                    const row = places.lanes[p.key] ?? null;
                    const its = row?.p ?? p;
                    const first = lanes.all.findIndex((l) => l.p.key === p.key) === i; // two of one piece can ask: its jobs stand there once
                    return (
                      <Fragment key={key}>
                        <LaneRow p={its} w={w} row={row} over={over !== null} said={words} height={heights.get(key)} restarting={restarts(w, answers[key], Date.now())} starting={!!starting?.has(w.offer?.taskId ?? '')} lit={lit(w.offer ? { kind: 'task', id: w.offer.taskId } : { kind: 'chat', id: w.chat })} jobs={first && its.jobs && <JobsFold jobs={its.jobs} open={!!jobsOpen[p.key]} onTurn={(on) => setJobsOpen((was) => ({ ...was, [p.key]: on }))} />} does={does} />
                        {first && jobsOpen[p.key] && <JobRows of={p.key} vendor={its.lit} jobs={its.jobs} keeps now={does.now} lit={job} onOpen={does.job} />}
                      </Fragment>
                    );
                  })}
                </ul>
              )}
              {!lanes.all.length && down > 0 && <div style={{ height: down }} />}
              <List head="Ended with a question" n={places.ended.length} shown={ended.length}>
                {ended.map(({ row: r, gone }) => (
                  <EndedLine key={r.key} row={r} gone={gone} lit={lit({ kind: 'chat', id: r.x.chatId })} job={job} does={does} />
                ))}
              </List>
            </section>
            <section className="hn-work" aria-label="At work">
              {([['At work', work], [USED_UP, limit], [SILENT, silent]] as const).map(([head, list]) => (
                <List key={head} head={head} n={list.length} quiet>
                  {list.map(({ row: r, gone }) => (
                    <PieceLine key={r.key} row={r} gone={gone} lit={lit(opensAt(r.p))} job={job} does={does} />
                  ))}
                </List>
              ))}
            </section>
          </div>
          {(!empty || isBefore || rows.length + places.merge.length > 0) && (
            <div className="hn-rest">
              <section className="hn-results" aria-label="Results">
                <h1 data-none={!news || undefined}>{news ? `${news} new ${news === 1 ? 'result' : 'results'}` : 'No new results'}</h1>
                <ul onMouseMove={() => void (onList.current = true)} onMouseLeave={() => ((onList.current = false), look())}>
                  {shown.map((r) => (
                    <ResultLine key={r.key} row={r} dim={!r.isNew} lit={!!r.out && lit(r.out.thing)} job={job} does={does} />
                  ))}
                </ul>
                {rows.length > shown.length && (
                  <button type="button" className="hn-older" onClick={() => setAllNew(true)}>
                    {rows.length - shown.length} more
                  </button>
                )}
                <List head="Still to merge" n={places.merge.length} beside={<MostReady />}>
                  {places.merge.map((r) => (
                    <ResultLine key={r.key} row={r} lit={!!r.out && lit(r.out.thing)} job={job} does={does} />
                  ))}
                </List>
              </section>
              {isBefore && (
                <section className="hn-before" aria-label="From before">
                  <h1>From before</h1>
                  <div onMouseMove={() => void (onNoticed.current = true)} onMouseLeave={() => ((onNoticed.current = false), look())}>
                    <List head="Noticed" n={toNotice.length}>
                      {noticed.map((x) => (
                        <NoticedLine key={x.key} x={x} lit={lit(x.thing)} does={does} />
                      ))}
                    </List>
                    {notes.length > noticed.length && (
                      <button type="button" className="hn-older" onClick={() => setAllNoticed(true)}>
                        {toNotice.length - noticed.length} more
                      </button>
                    )}
                  </div>
                  <List head="Earlier results" n={places.earlier.length} quiet>
                    {places.earlier.map((r) => (
                      <ResultLine key={r.key} row={r} before lit={!!r.out && lit(r.out.thing)} job={job} does={does} />
                    ))}
                  </List>
                  {places.older > 0 && (
                    <button type="button" className="hn-older" onClick={does.all}>
                      {places.older} older in All projects
                    </button>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
        {up > 0 && <div aria-hidden="true" style={{ height: up }} />}
      </main>
      {children}
    </div>
  );
}

// quiet: without its number, which another place says or nobody needs. shown: more rows than that stand there.
const List = ({ head, n, shown = n, quiet, beside, children }: { head: string; n: number; shown?: number; quiet?: boolean; beside?: ReactNode; children: ReactNode }) =>
  shown > 0 && (
    <>
      <h2>
        {head}
        {!quiet && <small>{n}</small>}
        {beside}
      </h2>
      <ul>{children}</ul>
    </>
  );

/* ---------- it stands still ---------- */

interface Stands {
  key: string;
  y: number; // in the page
  h: number;
  holds: boolean; // it asks, or he points at it
}
const isSeen = ({ y, h }: Stands, page: HTMLElement): boolean => y + h > page.scrollTop && y < page.scrollTop + page.clientHeight;
// The lanes that ask and the row at the left that he points at, that one first. The others only so that their places are known.
function asking(box: HTMLElement): Stands[] {
  const from = box.getBoundingClientRect().top;
  return [...box.querySelectorAll<HTMLElement>('.hn-first [data-item]')].map((x) => ({ x, on: x.matches(':hover') })).sort((a, b) => Number(b.on) - Number(a.on)).map(({ x, on }) => ({ key: x.dataset.item!, y: x.getBoundingClientRect().top - from, h: x.offsetHeight, holds: on || x.matches('.hn-lanes>:not([data-over])') }));
}

// A lane that asks and is in sight keeps its place in the window, whatever goes on above it: a line below the title that comes or goes.
// The row that he points at does too, and before the lanes. So a button is never brought under his hand, nor taken from it. of: the layout; in another one all is placed anew.
function useStandsStill(scroller: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>, of: string, pointed: RefObject<boolean>): { down: number; up: number } {
  const [moved, setMoved] = useState({ of, down: 0, up: 0 });
  const now = moved.of === of ? moved : { of, down: 0, up: 0 };
  const stood = useRef<{ of: string; all: Stands[] } | null>(null);
  const wentUp = useRef(0);
  useLayoutEffect(() => {
    const by = now.up - wentUp.current;
    wentUp.current = now.up;
    if (by && scroller.current) scroller.current.scrollTop += by;
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el?.clientHeight || !box.current) return;
    const all = asking(box.current);
    const before = stood.current;
    if (before?.of === of) {
      const held = all.map((c) => ({ c, y: before.all.find((x) => c.holds && x.key === c.key && isSeen(x, el))?.y })).find((x) => x.y !== undefined);
      const by = held ? held.c.y - held.y! : 0;
      if (Math.abs(by) > 0.1) {
        const next = holds(now, now.down - by, el.scrollTop);
        stood.current = { of, all: before.all.map((x) => ({ ...x, y: x.y + next.up - now.up })) };
        return setMoved({ of, ...next });
      }
    }
    stood.current = { of, all };
    el.style.overflowAnchor = all.some((c) => c.holds && isSeen(c, el)) ? 'none' : ''; // else the browser moves the page for it too
    if (!all.some((c) => c.holds) && !pointed.current && (now.down || now.up) && el.scrollTop >= now.up) setMoved({ of, down: 0, up: 0 }); // nobody asks any more
  });
  return now;
}

// Where the second column goes below the first while a thing is open, he finds the page as it was when that is shut.
function useBack(scroller: RefObject<HTMLElement | null>, open: boolean, other: boolean) {
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (open && other) before.current ??= el.scrollTop;
    else if (before.current !== null) {
      el.scrollTop = before.current;
      before.current = null;
    }
  }, [scroller, open, other]);
}

// How high each lane has been while it asked: it never gets lower, also not once he has answered, so those below it stand still.
function useHeights(box: RefObject<HTMLElement | null>, width: number): ReadonlyMap<string, number> {
  const all = useRef(new Map<string, number>());
  const of = useRef(width);
  if (of.current !== width) {
    of.current = width;
    all.current = new Map();
  }
  useLayoutEffect(() => {
    for (const el of box.current?.querySelectorAll<HTMLElement>('.hn-lanes>[data-item]:not([data-over])') ?? []) {
      const key = el.dataset.item!.slice('lane:'.length);
      all.current.set(key, Math.max(all.current.get(key) ?? 0, el.getBoundingClientRect().height));
    }
  });
  return all.current;
}

function arrows(e: React.KeyboardEvent<HTMLElement>) {
  const { key } = e;
  const on = e.target as HTMLElement;
  if ((key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'ArrowLeft' && key !== 'ArrowRight') || e.defaultPrevented || e.metaKey || e.altKey || on.closest('input,textarea,select')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-item]')];
  const spots = all.map((x) => x.getBoundingClientRect()).map((r) => ({ x: r.left + r.width / 2, y: r.top, h: r.height }));
  const next = nextSpot(spots, all.findIndex((x) => x.contains(on)), key);
  if (next === null) return;
  e.preventDefault();
  all[next]!.querySelector<HTMLElement>('.cw-name,textarea,button')?.focus();
}

/* ---------- the first start ---------- */

function First({ noAccount, chooses, projects, does }: { noAccount: string | null; chooses: boolean; projects: readonly Project[]; does: Does }) {
  const [text, setText] = useDraft('newchat:msg', ''); // the dialog has it too, and without a project asks for the folder
  const start = () => does.act({ do: 'new_chat' });
  return (
    <>
      <article className="hn-card" data-item="first">
        {noAccount ? (
          <>
            <p>{noAccount}</p>
            <div className="hn-buttons">
              <button type="button" className="hn-go" onClick={() => does.act({ do: 'setup' })}>
                Open Settings
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea
              aria-label="What should be done first?"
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
              <button type="button" className="hn-go" onClick={start}>
                {projects.length > 1 ? 'New chat' : projects[0] ? `New chat in ${named(projects[0].name)}` : 'Choose the folder'}
              </button>
              {chooses && (
                <button type="button" className="c-link" onClick={() => does.act({ do: 'guide' })}>
                  Set up accounts
                </button>
              )}
            </div>
          </>
        )}
      </article>
      <p className="hn-small">A chat that you start in a terminal shows here by itself.</p>
    </>
  );
}

const named = (project: string) => (project.length > 24 ? `${cutTo(project, 24).trimEnd()}…` : project);

// He has no project of his own yet: the chats that the app found are only read.
function Found({ home, does }: { home: HomeNow; does: Does }) {
  const n = home.folders!.reduce((sum, f) => sum + f.chats.length, 0);
  if (!n) return null;
  return (
    <p>
      {n === 1 ? '1 chat is' : `${n} chats are`} open on this Mac outside the app. It only reads {n === 1 ? 'it' : 'them'}.{' '}
      {home.folders!.map(({ project }) => (
        <button type="button" key={project.repoPath} className="c-link hn-make" onClick={() => does.act({ do: 'project', project })}>
          Make {project.name} a project
        </button>
      ))}
    </p>
  );
}
