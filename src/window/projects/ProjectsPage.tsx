// All projects: how each one goes as a whole. Where something goes on a project has an area: how much of it asks, failed, works and
// ended, his last order, the strip of the day, and a row for each piece of work, as on Home. Of a quiet one there is one line.
// columns.ts says what there is, useColumns.ts which have an area, kept.ts what he did by hand.
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Id, Project, ProjectDay } from '../../shared/protocol';
import type { JobNow } from '../../shared/jobs';
import { howItRuns, isShell } from '../../shared/request';
import { Icon } from '../components/icons';
import { RequestButton } from '../components/AllowButton';
import { Menu } from '../components/parts';
import { useCut } from '../components/useCut';
import { JobRows, JobsFold } from '../calm/jobRows';
import { goesOn, opensJob } from '../calm/jobs';
import { Sign, lasted } from '../calm/parts';
import { WorkRow } from '../calm/work';
import { widthsOf } from '../calm/widths';
import { modelAtWork } from '../counts';
import type { Merges } from '../home';
import type { Piece, Waiting } from '../home-new/brought';
import { howFar, inOneRow, joined, opensAt } from '../home-new/rows';
import { overOf, type OverActs, type Press } from '../map/next/over/state';
import { clock, fileOf, inputText, STILL_READING, wantsTo, type Model } from '../model';
import { sameThing, type Thing } from '../side/thing';
import type { Connection } from '../state/client';
import { sawFailed } from '../state/seen';
import { useSession } from '../state/session';
import { moved } from '../state/tabs';
import { WaysTo } from '../switches/ways';
import { switchesOn } from '../switches/on';
import { STARTED, askedOf, dayOf, daysOf, goesOf, needsNow, placesOf, startedSays, workersOf, type Column, type Lane, type Open, type Row } from './columns';
import type { Act, Kept } from './kept';
import { askedSince, axisOf, barsOf, roomOf, type Axis } from './day';
import { Strip } from './Strip';
import { useColumns } from './useColumns';
import { useDays } from './useDays';
import './projects.css';

const SOME = 20; // rows of an older day at a time

export interface ProjectsPageProps {
  model: Model;
  conn: Pick<Connection, 'send'>;
  projects: readonly Project[]; // in the order of the tabs, the hidden ones too
  merges: Merges; // what git said of the branches of the tasks
  kept: Kept;
  onKeep(act: Act, id: Id): void;
  opened: Thing | null; // at the right
  covered: number; // px that it takes
  side: number; // px that it has as he left it, also while nothing is open
  onOpen(thing: Thing): void;
  onMap(projectId: Id): void;
  onOrder(ids: Id[]): void;
  onNewChat(projectId: Id): void;
  onNewProject(): void;
  acts: OverActs; // to answer in the row, as on the map
  children?: ReactNode; // what lies over it: messages of the app
}

interface Doing {
  open(t: Thing): void;
  keep(what: Act, id: Id): void;
  map(id: Id): void;
  chat(projectId: Id): void;
  seen(q: Open): void;
  menu(id: Id, x: number, y: number): void;
  acts(): OverActs;
}

let left: { id: Id; y: number } | null = null; // the project he went to from here: back on it when he returns

export function ProjectsPage(props: ProjectsPageProps) {
  const { model, conn, projects, merges, kept, onKeep, opened, covered, side, onOrder, children } = props;

  /* ---------- the room ---------- */

  const page = useRef<HTMLElement>(null);
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = page.current!;
    const measure = () => void (el.clientWidth && setSize(el.clientWidth)); // 0: behind another page
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const room = widthsOf(size, side, covered);

  /* ---------- what there is, and where it stands ---------- */

  const [held, setHeld] = useState<Id | null>(null);
  const [shown, hidden] = [projects.filter((p) => !kept.hidden.includes(p.id)), projects.filter((p) => kept.hidden.includes(p.id))].map((list) => list.map((p) => p.id)) as [Id[], Id[]];
  const { all, whole, key } = useColumns(model, merges, kept, shown, room.columns, !!held);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const [stand, setStand] = useState<{ key: string; of: Id[][]; quiet: number } | null>(null);
  const places = stand?.key === key ? stand : { ...placesOf(whole, room.columns, () => 1), key };
  useLayoutEffect(() => {
    if (!size || stand?.key === key) return;
    const tall = (id: Id) => page.current!.querySelector<HTMLElement>(`.pj-col[data-col="${CSS.escape(id)}"]`)?.offsetHeight ?? 0;
    setStand({ key, ...placesOf(whole, room.columns, tall) });
  }, [key, size]); // eslint-disable-line react-hooks/exhaustive-deps
  // What he folds or moves with a key stands elsewhere then, and the keyboard stays with it.
  const follow = useRef<Id | null>(null);
  useLayoutEffect(() => {
    if (!follow.current || stand?.key !== key) return;
    page.current!.querySelector<HTMLElement>(`[data-head="${CSS.escape(follow.current)}"]`)?.focus();
    follow.current = null;
  }, [stand, key]);
  const quiet = shown.filter((id) => !whole.includes(id)).flatMap((id) => byId.get(id) ?? []).sort((a, b) => (b.rests[0]?.at ?? '').localeCompare(a.rests[0]?.at ?? ''));

  const beat = Math.floor(model.now / 30_000) * 30_000;
  const known = useMemo(() => whole.flatMap((id) => byId.get(id) ?? []).map((c) => knownOf(c, beat)), [whole, byId, beat]);
  const days = useDays(conn, model, whole, known);
  const axis = useMemo(() => {
    const all = [...whole.flatMap((id) => days.get(id) ?? []), ...known];
    return axisOf(all, askedSince(all, beat), beat);
  }, [whole, days, known, beat]);

  useEffect(() => {
    if (!left || !size) return;
    page.current!.scrollTop = left.y;
    page.current!.querySelector<HTMLElement>(`[data-head="${CSS.escape(left.id)}"]`)?.focus({ preventScroll: true });
    left = null;
  }, [size]);

  /* ---------- what he does ---------- */

  const latest = useRef(props);
  latest.current = props;
  const act = useMemo<Doing>(
    () => ({
      open: (t) => latest.current.onOpen(t),
      keep: (what, id) => latest.current.onKeep(what, id),
      chat: (id) => latest.current.onNewChat(id),
      seen: (q) => void latest.current.conn.send({ type: 'close_need', chatId: q.chatId, needId: q.id }).catch(() => {}),
      menu: (id, x, y) => setMenu({ id, x, y }),
      map(id) {
        left = { id, y: page.current?.scrollTop ?? 0 };
        latest.current.onMap(id);
      },
      acts: () => latest.current.acts,
    }),
    [],
  );
  const [menu, setMenu] = useState<{ id: Id; x: number; y: number } | null>(null);
  // In the place of that one, among all of them: a tab moves with it.
  const place = (id: Id, on: Id) => {
    const order = projects.map((p) => p.id);
    onOrder(moved(order, id, order.indexOf(on)));
  };
  const carry = useCarry(page, { hold: setHeld, over: place, fold: (id) => whole.includes(id) && onKeep('fold', id), unfold: (id) => whole.includes(id) || onKeep('open', id) });

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.defaultPrevented || at.closest('input,textarea')) return;
    const id = at.dataset.head;
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.altKey) {
      const to = id && by && whole[whole.indexOf(id) + by];
      if (!to || !whole.includes(id)) return;
      follow.current = id;
      place(id, to);
    } else if (id && e.key.toLowerCase() === 'f') {
      follow.current = id;
      onKeep(whole.includes(id) ? 'fold' : 'open', id);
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

  const through = hidden.flatMap((id) => {
    const c = byId.get(id);
    return c && needsNow(c) ? [{ c, first: c.lanes[0]!, more: c.lanes.length - 1 }] : [];
  });
  const note = model.offline ? 'Not connected. What stands here is from before; what the chats do now is not known.' : model.app.readsOpenChats ? STILL_READING : '';
  const rest = (
    <Quiet all={quiet} hidden={hidden.flatMap((id) => byId.get(id) ?? [])} opened={opened} held={held} now={model.now} offline={model.offline} act={act} onNew={() => latest.current.onNewProject()} />
  );
  return (
    <div className="pj-box">
      <main className="pj c-page" ref={page} aria-label="All projects" data-held={held ?? undefined} onKeyDown={onKeyDown} onPointerDown={carry}>
        {(note || through.length > 0) && (
          <header className="pj-top" style={{ maxWidth: size ? size - covered : undefined }}>
            {note && <p>{note}</p>}
            {through.map(({ c, first, more }) => (
              <p key={c.id}>
                <button type="button" className="c-link pj-through" data-is={first.w?.is === 'failed' ? 'failed' : 'asks'} onClick={() => act.open(thingOf(first))}>
                  {c.name}, hidden: {first.p.name} {first.w?.is === 'failed' ? 'failed' : `asks: ${first.w ? first.w.question : first.q.text}`}
                </button>
                {more > 0 && <span>and {more} more there</span>}
              </p>
            ))}
          </header>
        )}
        {size > 0 && (
          <div className="pj-places" data-under={room.under || undefined} style={{ '--gap': `${room.gap}px` } as CSSProperties}>
            {places.of.map((ids, i) => (
              <div key={i} className="pj-place" style={{ width: i === 2 ? room.last : room.first }}>
                {ids.map((id) => {
                  const c = byId.get(id);
                  return c && <Area key={id} c={c} now={beat} opened={opened} axis={axis} day={days.get(id) ?? null} held={held === id} offline={model.offline} acts={props.acts} act={act} />;
                })}
                {i === places.quiet && rest}
              </div>
            ))}
          </div>
        )}
      </main>
      {menu && (
        <Menu
          label={`More of ${byId.get(menu.id)?.name}`}
          at={menu}
          onClose={(back) => {
            setMenu(null);
            if (back) page.current?.querySelector<HTMLElement>(`[data-head="${CSS.escape(menu.id)}"]`)?.focus();
          }}
          items={[
            { label: whole.includes(menu.id) ? 'Fold' : 'Unfold', keys: 'F', onPick: () => act.keep(whole.includes(menu.id) ? 'fold' : 'open', menu.id) },
            { label: 'Hide', keys: 'H', title: 'Hide it here and in the tabs. Its questions still show', onPick: () => act.keep('hide', menu.id) },
            'line',
            ...(byId.get(menu.id)?.found ? [] : [{ label: 'New chat here', keys: 'N', onPick: () => act.chat(menu.id) }]), // the dialog knows only his own projects
            { label: 'Open its map', onPick: () => act.map(menu.id) },
          ]}
        />
      )}
      {children}
    </div>
  );
}

const thingOf = ({ w, q }: Lane): Thing => (!w ? { kind: 'chat', id: q.chatId } : w.offer ? { kind: 'task', id: w.offer.taskId } : { kind: 'chat', id: w.card.id });
const keyOf = ({ w, q }: Lane): string => (w ? w.key : `ended:${q.chatId}:${q.id}`);
const stands = (l: Lane): boolean => !!l.w || !!l.q.row; // its piece stands there and in no list below
const lit = (opened: Thing | null, t: Thing) => sameThing(opened, t);

function Acts({ c, folded, act }: { c: Column; folded?: boolean; act: Doing }) {
  return (
    <div className="pj-acts">
      <button type="button" title={folded ? 'Show all of it (F)' : 'Fold it to one line (F)'} onClick={() => act.keep(folded ? 'open' : 'fold', c.id)}>
        {folded ? 'Unfold' : 'Fold'}
      </button>
      <button type="button" title="Hide it here and in the tabs. Its questions still show (H)" onClick={() => act.keep('hide', c.id)}>
        Hide
      </button>
      <button
        type="button"
        aria-label={`More of ${c.name}`}
        aria-haspopup="menu"
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          act.menu(c.id, b.left, b.bottom + 4);
        }}
      >
        <Icon name="more" />
      </button>
    </div>
  );
}
const menuAt = (id: Id, act: Doing) => (e: React.MouseEvent) => (e.preventDefault(), act.menu(id, e.clientX, e.clientY));

/* ---------- one where something goes on ---------- */

const knownOf = (c: Column, now: number): ProjectDay => ({ projectId: c.id, from: '', to: new Date(now).toISOString(), chats: c.known });

const Area = memo(function Area({ c, now, opened, axis, day, held, offline, acts, act }: { c: Column; now: number; opened: Thing | null; axis: Axis | null; day: ProjectDay | null; held: boolean; offline: boolean; acts: OverActs; act: Doing }) {
  const [over, setOver] = useState<string | null>(null); // the piece that he points at, in the strip or in the rows
  const { now: ended, head, yesterday, before } = useMemo(() => daysOf(c.rests, now, askedOf(c)), [c, now]);
  const model = acts.model;
  const workers = useMemo(() => workersOf(c), [c]);
  const named = (id: Id) => model.named(id)?.name;
  // Another one only when a piece came or stands otherwise, as the rows move then anyway: never because the engine answered.
  const room = useMemo(() => (axis ? roomOf(day, knownOf(c, now), workers, axis, named) : 0), [workers.map((w) => `${w.key} ${w.is}`).sort().join(), !axis]); // eslint-disable-line react-hooks/exhaustive-deps
  const bars = useMemo(() => (day && axis ? barsOf(day, workers, axis, named, room) : []), [workers, day, axis, room]); // eslint-disable-line react-hooks/exhaustive-deps
  const things = new Map<string, Thing>([...c.started.slice(0, 1).map((r) => [STARTED, r.thing] as const), ...c.jobs.map((j) => [j.key, opensJob(model, j)] as const), ...c.rests.map((r) => [r.key, r.thing] as const), ...[...c.works, ...c.limit, ...c.silent].map((p) => [p.key, opensAt(p)] as const), ...c.lanes.filter(stands).toReversed().map((l) => [l.p.key, thingOf(l)] as const)]);
  const [jobsOpen, setJobsOpen] = useSession<Record<string, boolean>>('jobs:lanes', {}); // the lanes whose jobs he opened below them, here and on Home
  // The jobs of its agents, directly below it.
  const jobs = (of: string, all: JobNow[] | undefined, shut = false) => all && <JobRows key={`jobs ${of}`} of={of} jobs={all} vendor={modelAtWork(model, all.flatMap((j) => model.chat(j.leadId) ?? []))} shut={shut} now={now} lit={opened?.kind === 'job' ? opened.key : null} over={over} onOpen={(j) => act.open(opensJob(acts.model, j))} />;
  const row = (r: Row) => [<Ended key={r.key} r={r} now={now} over={over === r.key} opened={opened} act={act} />, jobs(r.key, r.jobs, true)];
  const list = (name: string, all: readonly Piece[]) =>
    all.length > 0 && (
      <>
        <h2>{name}</h2>
        <ul>
          {all.map((p) => [<Goes key={p.key} p={p} model={model} now={now} over={over === p.key} opened={opened} act={act} />, jobs(p.key, p.jobs, p.is !== 'works' && !p.jobs?.some(goesOn))])}
        </ul>
      </>
    );
  return (
    <section
      className="pj-col"
      data-col={c.id}
      aria-label={c.name}
      data-is={held ? 'held' : undefined}
      onPointerOver={(e) => {
        const at = (e.target as Element).closest<HTMLElement>('.cw-row')?.dataset.item;
        if (at !== undefined) setOver(at);
        else if (!(e.target as Element).closest('.pj-bars')) setOver(null);
      }}
      onPointerLeave={() => setOver(null)}
    >
      <header className="pj-head" onContextMenu={menuAt(c.id, act)}>
        <h1>
          <button type="button" data-head={c.id} title="Open its map" onClick={() => act.map(c.id)}>
            {c.name}
          </button>
        </h1>
        <Acts c={c} act={act} />
        <HowItGoes c={c} now={now} offline={offline} act={act} />
        {c.order && (
          <button type="button" className="pj-order" title={c.order.text} onClick={() => act.open({ kind: 'chat', id: c.order!.chatId })}>
            You, {dayOf(c.order.at, now, clock)}: {c.order.text}
          </button>
        )}
      </header>
      {axis && room > 0 && (day || !offline) && <Strip bars={bars} room={room} axis={axis} over={over} onOver={setOver} onOpen={(b) => act.open(things.get(b.key) ?? { kind: 'chat', id: b.key })} />}
      {c.lanes.length > 0 && (
        <ul className="pj-lanes">
          {c.lanes.map((l, i) => {
            const { key, jobs: its } = l.p;
            const first = c.lanes.findIndex((x) => x.p.key === key && stands(x)) === i;
            const fold = first && its && <JobsFold jobs={its} open={!!jobsOpen[key]} onTurn={(on) => setJobsOpen((was) => ({ ...was, [key]: on }))} />;
            const at = { now, lit: over === key || lit(opened, thingOf(l)), jobs: fold, act };
            return [l.w ? <LaneRow key={keyOf(l)} l={l} {...at} acts={acts} /> : <OpenRow key={keyOf(l)} p={l.p} q={l.q} {...at} />, first && jobsOpen[key] && jobs(key, its)];
          })}
        </ul>
      )}
      {list('At work', c.works)}
      {list('Used up', c.limit)}
      {list('Silent', c.silent)}
      {ended.length > 0 && (
        <div className="pj-done">
          <h2>{head === 'today' ? 'Finished today' : 'Finished yesterday'}</h2>
          <ul>{ended.map(row)}</ul>
        </div>
      )}
      <Older of={c.id} name="Yesterday" rows={yesterday} row={row} />
      <Older of={c.id} name="Before" rows={before} row={row} />
      <Older of={c.id} name="Started" says={startedSays(c.started.length)} rows={c.started} row={row} />
      {!c.lanes.length && !c.works.length && !c.limit.length && !c.silent.length && !c.rests.length && !c.started.length && (
        <p className="pj-none">
          Nothing here yet.{' '}
          {!c.found && (
            <button type="button" className="c-link" onClick={() => act.chat(c.id)}>
              New chat
            </button>
          )}
        </p>
      )}
    </section>
  );
});

function HowItGoes({ c, now, offline, act }: { c: Column; now: number; offline: boolean; act: Doing }) {
  const ways = useContext(WaysTo);
  if (offline) return <p className="pj-goes">Not known</p>;
  const { parts, done, ready, jobs } = goesOf(c, now);
  const see = () => (ways && switchesOn(ways.model, c.id) ? ways.open(c.id) : act.open(ready!.rows[0]!.link!.thing));
  return (
    <p className="pj-goes">
      {parts.map((p) => (p.is === 'quiet' ? <span key={p.says}>{p.says}</span> : <b key={p.says} data-is={p.is}>{p.says}</b>))}
      {done && (
        <span>
          {done}
          {ready && (
            <>
              {/: /.test(done) ? ', ' : ': '}
              {/^\d+ /.exec(ready.says)![0]}
              <button type="button" className="c-link" onClick={see}>
                {ready.says.replace(/^\d+ /, '')}
              </button>
            </>
          )}
        </span>
      )}
      {jobs && <span>{jobs}</span>}
      {!parts.length && !done && <span>{c.rests[0] ? `Quiet since ${dayOf(c.rests[0].at, now, clock).replace('Yesterday', 'yesterday')}` : c.found ? 'Found on this Mac' : 'Quiet'}</span>}
    </p>
  );
}

function Goes({ p, model, now, over, opened, act }: { p: Piece; model: Model; now: number; over: boolean; opened: Thing | null; act: Doing }) {
  const works = p.is === 'works';
  const { agents: failed } = p.far;
  const agents = failed && (
    <button type="button" className="c-link" data-is="failed" onClick={() => act.open(failed.thing)}>
      {failed.says}
    </button>
  );
  const { way } = p;
  const oneRow = !!p.jobs && !way; // a button to press is never cut
  const far = (parts: ReactNode[]) => (oneRow ? inOneRow(p, parts) : joined(parts));
  const move = way && (
    <RequestButton requestKey={`${way.chatId}:move:${way.to.id}`} className="c-link" onPress={() => act.acts().onMove(way.chatId, way.to.id)}>
      Move to {way.to.name}
    </RequestButton>
  );
  return (
    <WorkRow
      item={p.key}
      is={works ? 'works' : 'open'}
      still={!works}
      vendor={works ? modelAtWork(model, p.chats.flatMap((id) => model.chat(id) ?? [])) : null}
      name={p.name}
      state={p.saysAt && dayOf(p.saysAt, now, clock)}
      at={p.saysAt}
      text={[p.by, p.says].filter(Boolean).join(': ')}
      title={p.says}
      far={far([p.far.at && <span className="cw-by">{p.far.vendor && <Sign vendor={p.far.vendor} size={11} />}{p.far.at}</span>, ...howFar(p, 'all', oneRow ? 'agents' : undefined), agents, move].filter(Boolean))}
      lit={over || lit(opened, opensAt(p)) || (opened?.kind === 'chat' && p.chats.includes(opened.id))}
      onOpen={() => act.open(opensAt(p))}
    />
  );
}

// The verdict on its task, and what he may not have heard beside it.
const Verdict = ({ link, act }: { link: NonNullable<Row['link']>; act: Doing }) => (
  <>
    <button type="button" className="c-link" data-is={link.failed ? 'failed' : undefined} onClick={() => act.open(link.thing)}>
      {link.says}
    </button>
    {link.beside && ` · ${link.beside}`}
  </>
);

function Ended({ r, now, over, opened, act }: { r: Row; now: number; over: boolean; opened: Thing | null; act: Doing }) {
  return (
    <WorkRow
      item={r.key}
      is={r.is}
      before={!r.isNew}
      name={r.name}
      state={[r.word, dayOf(r.at, now, clock)].filter(Boolean).join(' ')}
      at={r.at}
      most={1}
      title={(r.link ? [r.link.says, r.link.beside].filter(Boolean).join(' · ') : r.text) || undefined}
      text={
        r.link ? <Verdict link={r.link} act={act} /> : r.text
      }
      lit={over || lit(opened, r.thing)}
      onOpen={() => act.open(r.thing)}
    />
  );
}

// What lies further back is one line with its number, and opens in place. says: that line, with the number in it.
function Older({ of, name, says, rows, row }: { of: Id; name: string; says?: string; rows: readonly Row[]; row(r: Row): ReactNode }) {
  const [open, setOpen] = useSession<number>(`projects:older:${of}:${name}`, 0);
  if (!rows.length) return null;
  return (
    <>
      <button type="button" className="pj-older" aria-expanded={open > 0} onClick={() => setOpen(open ? 0 : SOME)}>
        <Icon name="chevron" /> {says ?? name} {!says && <span>{rows.length}</span>}
      </button>
      {open > 0 && <ul className="pj-done">{rows.slice(0, open).map(row)}</ul>}
      {open > 0 && rows.length > open && (
        <button type="button" className="pj-older" onClick={() => setOpen(open + SOME)}>
          <i /> {Math.min(SOME, rows.length - open)} more <span>of {rows.length - open}</span>
        </button>
      )}
    </>
  );
}

/* ---------- who needs him ---------- */

type Asks = Extract<Lane, { w: Waiting }>;
const upper = (s: string) => s.replace(/^./, (x) => x.toUpperCase());

// A command is never whole here, so there is no Allow: he reads all of it at the side.
function LaneRow({ l, now, lit, jobs, acts, act }: { l: Asks; now: number; lit: boolean; jobs: ReactNode; acts: OverActs; act: Doing }) {
  const { p, w } = l;
  const open = () => act.open(thingOf(l));
  const failed = w.is === 'failed';
  const seen = (id: Id) => {
    const c = acts.model.chat(id);
    if (c) sawFailed(c);
  };
  const age = w.at ? now - Date.parse(w.at) : 0;
  const cut = w.card?.kind === 'cut';
  const word = failed ? 'Failed' : cut ? 'Cut off' : '';
  const state = word ? [word, w.at && dayOf(w.at, now, clock)].filter(Boolean).join(' ') : [w.offer ? 'Suggested' : 'Asks you', age >= 60_000 && lasted(age)].filter(Boolean).join(', ');
  const base = { item: p.key, is: failed ? ('failed' as const) : ('asks' as const), name: p.name, state, at: w.at, lane: true, lit, onOpen: open };
  const link = (says: string, go = open) => (
    <span className="pj-act">
      <button type="button" className="c-link" onClick={go}>
        {says}
      </button>
    </span>
  );
  if (w.offer) return <WorkRow {...base} text={`${w.offer.by}: ${w.offer.why}`} most={1}>{link('Open to start')}</WorkRow>;
  const { card } = w;
  if (card.ask) return <AskRow l={l} base={base} jobs={jobs} acts={acts} act={act} />;
  const who = (does: string) => (w.job ? `${w.who ? `${w.who}: its` : 'Its'} job ${w.job} ${does}` : w.who ? `${w.who} ${does}` : upper(does));
  if (card.pending) {
    const { tool, input } = card.pending;
    const file = fileOf(tool, input);
    const how = howItRuns(tool, input);
    const line = inputText(tool, input).trim().split('\n')[0];
    const does = file ? `wants to change ${file.split('/').at(-1)!}` : isShell(tool) ? `wants to run${how && ` ${how}:`} ` : `wants to ${wantsTo(tool, input)}`;
    return (
      <WorkRow {...base} text={<>{who(does)}{!file && isShell(tool) && <code>{line}</code>}</>} most={1}>
        {link('Open to allow')}
        {jobs}
      </WorkRow>
    );
  }
  if (failed)
    return (
      <WorkRow {...base} text={[w.who, w.question].filter(Boolean).join(': ')} title={w.question} most={1}>
        <span className="pj-act">
          {card.can === 'restart' && (
            <RequestButton className="c-link" requestKey={`${card.id}:restart`} title="Starts its CLI again. The chat keeps what it knew." onPress={() => acts.onRestart(card.id)}>
              Restart
            </RequestButton>
          )}
          {card.can !== 'restart' && (
            <button type="button" className="c-link" onClick={open}>
              Open the chat
            </button>
          )}
          <RequestButton className="c-link" requestKey={`${card.id}:seen`} title="It stands with what ended then, and counts nowhere any more" onPress={() => seen(card.id)}>
            Seen
          </RequestButton>
        </span>
        {jobs}
      </WorkRow>
    );
  const text = card.trust ? who('asks whether you trust this project') : cut ? 'The app quit in the middle of its turn.' : [w.who, card.kind === 'permission' ? card.word : w.question].filter(Boolean).join(': ');
  return <WorkRow {...base} text={text} title={w.question} most={3}>{link(cut ? 'Open the chat' : w.where || card.screen ? 'See what it asks' : 'Open to answer')}{jobs}</WorkRow>;
}

const TAKES = 5_000; // ms: an answer that was not taken by then gives the buttons back

// A question is whole here, up to three lines, and a press on a short answer is the answer. A longer one is answered at the side.
function AskRow({ l: { w }, base, jobs, acts, act }: { l: Asks; base: Omit<Parameters<typeof WorkRow>[0], 'text'>; jobs: ReactNode; acts: OverActs; act: Doing }) {
  const c = acts.model.chat(w.card!.id);
  const over = c && overOf(acts, c);
  const [question, unread] = useCut<HTMLSpanElement>(w.question);
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(''), TAKES);
    return () => clearTimeout(timer);
  }, [said]);
  if (said) return <WorkRow {...base} state="" text={`You said: ${said}`} />;
  const presses = (over?.ask && (unread ? over.cut : over.presses)) || [];
  const short = presses.filter((p) => p.is === 'other');
  const go = (p: Press) => {
    setSaid(p.label);
    void Promise.resolve(p.go()).then((ok) => ok === false && setSaid(''));
  };
  return (
    <WorkRow {...base} text={<span ref={question} className="pj-question">{[w.who, w.question].filter(Boolean).join(': ')}</span>} title={w.question} most={3}>
      <div className="pj-answers">
        {short.map((p) => (
          <RequestButton key={p.label} requestKey={`${w.key}:${p.label}`} onPress={() => go(p)}>
            {p.label}
          </RequestButton>
        ))}
        {(short.length > 0 || presses.length > 0 || !over) && (
          <RequestButton requestKey={`${w.key}:open`} onPress={() => act.open({ kind: 'chat', id: w.card!.id })}>
            {short.length ? 'Write an answer' : 'Open to answer'}
          </RequestButton>
        )}
        {over?.notes.map((n) => <small key={n}>{n}</small>)}
      </div>
      {jobs}
    </WorkRow>
  );
}

// Its turn ended with a question: he writes to it, or puts the question away, as on Home.
function OpenRow({ p, q, now, lit, jobs, act }: { p: Piece; q: Open; now: number; lit: boolean; jobs: ReactNode; act: Doing }) {
  const open = () => act.open({ kind: 'chat', id: q.chatId });
  const age = now - Date.parse(q.at);
  const link = q.row?.link;
  return (
    <WorkRow item={p.key} is="ended" name={p.name} state={['Asks you', age >= 60_000 && lasted(age)].filter(Boolean).join(', ')} at={q.at} text={`${q.who ? `${q.who} ended` : 'Ended'} with a question: ${q.text}`} title={q.text} most={3} far={link && <Verdict link={link} act={act} />} lane lit={lit} onOpen={open}>
      <div className="pj-answers">
        <RequestButton requestKey={`${q.chatId}:${q.id}:open`} onPress={open}>
          Write an answer
        </RequestButton>
        <RequestButton requestKey={`${q.chatId}:${q.id}:seen`} title="Answered, or not needed any more" onPress={() => act.seen(q)}>
          Seen
        </RequestButton>
      </div>
      {jobs}
    </WorkRow>
  );
}

/* ---------- the quiet ones ---------- */

// One line for each. Does something begin there while he looks, the line says so in the place of its last piece: it gets its area when he
// comes again.
function Quiet({ all, hidden, opened, held, now, offline, act, onNew }: { all: readonly Column[]; hidden: readonly Column[]; opened: Thing | null; held: Id | null; now: number; offline: boolean; act: Doing; onNew(): void }) {
  return (
    <section className="pj-quiet" aria-label="Quiet projects">
      {all.length > 0 && <h1>Quiet</h1>}
      <ul>
        {all.map((c) => {
          const last = c.rests[0];
          const [goes] = offline ? [] : goesOf(c, now).parts;
          const first = c.lanes[0] ? thingOf(c.lanes[0]) : [...c.works, ...c.limit, ...c.silent].map(opensAt)[0];
          const thing = goes ? first : last?.thing;
          return (
            <li key={c.id} data-col={c.id} data-is={held === c.id ? 'held' : undefined} data-new={(!offline && last?.isNew) || !!goes || undefined} data-lit={(thing && lit(opened, thing)) || undefined} onContextMenu={menuAt(c.id, act)}>
              <button type="button" data-head={c.id} title="Open its map" onClick={() => act.map(c.id)}>
                {c.name}
              </button>
              {thing ? (
                <button type="button" className="pj-last" data-is={goes?.is} onClick={() => act.open(thing)}>
                  {goes?.says ?? last!.name}
                </button>
              ) : (
                <span className="pj-last">{c.found ? 'Found on this Mac' : 'Nothing yet'}</span>
              )}
              <Acts c={c} folded act={act} />
              {last && !goes && <time dateTime={last.at}>{dayOf(last.at, now, clock)}</time>}
            </li>
          );
        })}
      </ul>
      <button type="button" className="pj-new" onClick={onNew}>
        New project
      </button>
      {hidden.length > 0 && (
        <p className="pj-back">
          {hidden.length} hidden:{' '}
          {hidden.map((c) => (
            <button key={c.id} type="button" title={`Show ${c.name} again`} onClick={() => act.keep('show', c.id)}>
              {c.name}
            </button>
          ))}
        </p>
      )}
    </section>
  );
}

/* ---------- the keys, and carrying a head ---------- */

// Up and down in a place, left and right to the head beside it. false: this key is not for it.
function walk(page: HTMLElement, from: HTMLElement, key: string): boolean {
  const cols = [...page.querySelectorAll<HTMLElement>('.pj-place')].filter((p) => p.querySelector('button'));
  const n = cols.findIndex((c) => c.contains(from));
  const side = { ArrowLeft: -1, ArrowRight: 1 }[key];
  const by = { ArrowUp: -1, ArrowDown: 1 }[key];
  let to: HTMLElement | undefined | null;
  if (side) {
    const y = from.getBoundingClientRect().top;
    const far = (h: HTMLElement) => Math.abs(h.getBoundingClientRect().top - y);
    to = [...(cols[n < 0 ? 0 : n + side]?.querySelectorAll<HTMLElement>('[data-head]') ?? [])].sort((a, b) => far(a) - far(b))[0];
  } else if (by && n >= 0) {
    const all = [...cols[n]!.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter((b) => !b.closest('.pj-acts'));
    to = all[all.indexOf(from) + by];
  } else if (by) to = cols[0]?.querySelector<HTMLElement>('[data-head]');
  to?.focus();
  return !!(side || by);
}

// A head is pulled to the place of another one, to the quiet ones, or from there to those that have an area.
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
      let last: string | null = null;
      const move = (ev: PointerEvent) => {
        if (!on && Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) < 5) return;
        if (!on) now.current.hold(id);
        on = true;
        const cols = [...page.current!.querySelectorAll<HTMLElement>('.pj-col')];
        const mine = cols.findIndex((c) => c.dataset.col === id);
        const over = cols.findIndex((c) => {
          const r = c.getBoundingClientRect();
          return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        });
        // Once for each one that it comes over: they have changed places then, and it may lie over the same one still.
        const under = over >= 0 && over !== mine ? cols[over]!.dataset.col! : null;
        if (mine >= 0 && under && under !== last) now.current.over(id, under);
        last = under;
      };
      const end = (ev: PointerEvent) => {
        stop.current?.();
        if (!on) return;
        now.current.hold(null);
        const el = ev.type === 'pointerup' ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
        if (el?.closest('.pj-quiet')) now.current.fold(id);
        else if (el?.closest('.pj-places')) now.current.unfold(id);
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
