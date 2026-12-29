// The app as a small window beside the editor: from above, by how much it calls him, who needs him, what is finished, what is at
// work and the rest of the week. It answers nothing: a press on a row brings the whole window, with that chat or task open.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { OrchestratorBridge } from '../../main/bridge';
import type { Id } from '../../shared/protocol';
import { Sign } from '../calm/parts';
import { NOBODY_WAITS } from '../counts';
import { holdRows, mergeAsks, share } from '../home';
import type { Model } from '../model';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { openedOnHome } from '../state/opened';
import { useSession } from '../state/session';
import type { By } from './press';
import { foldTo, headOf, smallOf, type Folded, type Group, type Row, type Sizes, type Small } from './rows';
import './small.css';

const byOf = (e: MouseEvent): By => (e.detail ? 'pointer' : 'key');

export interface SmallWindowProps {
  model: Model;
  before: Model; // while it is not connected: as it was before
  conn: Connection;
  since: string;
  projects: readonly Id[]; // in the order of the tabs
  note: string; // what the app itself has to say
  bridge?: Pick<OrchestratorBridge, 'onPin' | 'setPin'>;
  onRow(row: Pick<Row, 'thing' | 'opens'>, by: By): void;
  onWhole(by: By): void;
  onFoot(to: 'settings' | 'night', by: By): void;
}

export function SmallWindow({ model, before, conn, since, projects, note, bridge, onRow, onWhole, onFoot }: SmallWindowProps) {
  const merges = useMerges(conn, useMemo(() => mergeAsks(model), [model]), !model.offline, since, true);
  const [opened] = useState(() => new Set(openedOnHome()));
  const order = projects.join(' ');
  const was = useRef<Small | null>(null);
  // A part that says the same stays the same: then nothing is drawn.
  const now = useMemo(() => (was.current = share(was.current as Small, smallOf(model, before, merges, opened, projects))), [model, before, merges, opened, order]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef({ conn, onRow, onWhole, onFoot });
  latest.current = { conn, onRow, onWhole, onFoot };
  const press = useCallback((row: Pick<Row, 'thing' | 'opens'>, by: By) => latest.current.onRow(row, by), []);
  const whole = useCallback((by: By) => latest.current.onWhole(by), []);
  const foot = useCallback((to: 'settings' | 'night', by: By) => latest.current.onFoot(to, by), []);
  const seen = useCallback((row: Row) => {
    for (const chatId of row.marks) void latest.current.conn.send({ type: 'mark_read', chatId }).catch(() => {});
  }, []);
  return (
    <Frame bridge={bridge} onWhole={onWhole}>
      <Page now={now} note={note} onRow={press} onSeen={seen} onWhole={whole} onFoot={foot} />
    </Frame>
  );
}

// Before the engine has said what there is.
export const SmallWait = ({ bridge, onWhole, children }: Pick<SmallWindowProps, 'bridge' | 'onWhole'> & { children: ReactNode }) => (
  <Frame bridge={bridge} onWhole={onWhole}>
    <div className="sw-page">
      <section className="sw-top">
        <p className="sw-note" role="status">
          {children}
        </p>
      </section>
    </div>
  </Frame>
);

function Frame({ bridge, onWhole, children }: Pick<SmallWindowProps, 'bridge' | 'onWhole'> & { children: ReactNode }) {
  const [pin, setPin] = useState(true);
  useEffect(() => bridge?.onPin(setPin), [bridge]);
  return (
    <main className="sw" aria-label="Small window">
      <header className="sw-bar">
        <div className="sw-lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        {bridge && (
          <>
            <button className="sw-icon" aria-pressed={pin} aria-label="Stays in front of other windows" title={pin ? 'Stays in front of other windows. Press to let them cover it.' : 'Keep it in front of other windows'} onClick={() => bridge.setPin(!pin)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path className="fill" d="M5.5 2.5h5l-.6 4.2 2.1 2.3H4l2.1-2.3Z" />
                <path d="M8 9v4.8" />
              </svg>
            </button>
            <button className="sw-icon" aria-label="Whole window" title="Whole window (⌘B)" aria-keyshortcuts="Meta+B" onClick={(e) => onWhole(byOf(e))}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect x="1.8" y="3" width="12.4" height="10" rx="1.6" />
                <path d="M1.8 6h12.4" />
              </svg>
            </button>
          </>
        )}
      </header>
      {children}
    </main>
  );
}

/* ---------- what stands there ---------- */

type Open = Partial<Record<'done' | 'work' | 'seen', boolean>>; // what he opened or folded himself
const GROUPS: readonly Group[] = ['waits', 'done', 'work', 'seen'];
const NOTHING: Open = {};
const over = (r: Row): Row => ({ ...r, over: true, isNew: false });

const Page = memo(function Page({ now, note, onRow, onSeen, onWhole, onFoot }: Pick<SmallWindowProps, 'note' | 'onRow' | 'onWhole' | 'onFoot'> & { now: Small; onSeen(row: Row): void }) {
  const [own, setOwn] = useSession<Open>('small:open', NOTHING); // until the app starts again
  const box = useRef<HTMLDivElement>(null);
  const held = usePoints(box);
  const had = useRef<Record<Group, readonly Row[]> | null>(null);
  const rows = Object.fromEntries(GROUPS.map((g) => [g, holdRows(had.current?.[g] ?? null, now.rows[g], held, over).rows])) as Record<Group, Row[]>;
  useLayoutEffect(() => void (had.current = rows));

  const [size, folded] = useFolded(box, now, rows, note);
  const { offline, needs, single } = now;
  const list = (g: Group, most = Infinity) => rows[g].slice(0, most).map((r) => <Line key={r.key} r={r} group={g} single={single} offline={offline} onRow={onRow} onSeen={onSeen} />);
  const turn = (g: keyof Open, on: boolean) => setOwn((o) => ({ ...o, [g]: on }));

  if (now.empty)
    return (
      <div className="sw-page" ref={box}>
        <section className="sw-top">
          <p className="sw-head">You have no project yet.</p>
          <p className="sw-note">
            <button className="sw-link" onClick={(e) => onWhole(byOf(e))}>
              Open the whole window
            </button>{' '}
            to begin.
          </p>
        </section>
        <Foot now={now} note={note} onFoot={onFoot} onWhole={onWhole} />
      </div>
    );

  // While it is measured all of it stands there, as if he had opened nothing: what he opens folds nothing else.
  const f = folded;
  const doneRows = !f ? Infinity : own.done === true ? Infinity : own.done === false ? 0 : f.done;
  const works = !f ? 'rows' : own.work === true ? 'rows' : own.work === false ? 'by' : f.work;
  const [done, work, seen] = [headOf(now, 'done'), headOf(now, 'work'), headOf(now, 'seen')];
  const shown = Math.min(rows.done.length, doneRows);
  return (
    <div className="sw-page" ref={box} data-offline={offline || undefined} data-single={single || undefined}>
      <section className="sw-top">
        {offline && (
          <>
            <p className="sw-head">Not connected</p>
            <p className="sw-note">What stands here is from before. What the chats do now is not known.</p>
          </>
        )}
        {needs > 0 ? (
          offline ? (
            <h2 className="sw-head">{needs} needed you</h2>
          ) : (
            <h2 className="sw-head sw-need" data-asks={now.asks || undefined} aria-label={`${needs} ${needs === 1 ? 'needs' : 'need'} you`}>
              <i>{needs}</i>
              {needs === 1 ? 'needs you' : 'need you'}
            </h2>
          )
        ) : now.ended && !offline && !now.reads ? (
          <button className="sw-head" title="Open the chat in the whole window" onClick={(e) => onRow({ thing: { kind: 'chat', id: now.ended!.opens }, opens: [] }, byOf(e))}>
            {now.ended.says}
          </button>
        ) : (
          !offline && <p className="sw-head">{now.reads || NOBODY_WAITS}</p>
        )}
        <Waits size={size} all={rows.waits.length} shown={f?.waits ?? rows.waits.length}>
          {list('waits')}
        </Waits>
      </section>
      <div className="sw-rest" style={f ? { minHeight: f.heads } : undefined}>
        {(done || rows.done.length > 0) && (
          <section className="sw-group">
            {done && <Head h={done} open={shown > 0} onTurn={() => turn('done', !shown)} />}
            {list('done', doneRows)}
            {shown > 0 && shown < rows.done.length && (
              <button className="sw-more" onClick={() => turn('done', true)}>
                {rows.done.length - shown} more
              </button>
            )}
          </section>
        )}
        {work || rows.work.length > 0 ? (
          <section className="sw-group">
            {work && <Head h={work} open={works === 'rows'} onTurn={() => turn('work', works !== 'rows')} />}
            {works === 'rows' && list('work')}
            {(works === 'by' || !f) && now.by.length > 0 && (
              <button className="sw-by" onClick={() => turn('work', true)}>
                {now.by.map((x, i) => (
                  <span key={x}>
                    <span>{i < now.by.length - 1 ? `${x},` : x}</span>{' '}
                  </span>
                ))}
              </button>
            )}
          </section>
        ) : (
          !offline &&
          !now.reads && (
            <section className="sw-group">
              <p className="sw-note">Nobody is at work</p>
            </section>
          )
        )}
        {seen && (
          <section className="sw-group">
            <Head h={seen} open={!!own.seen} onTurn={() => turn('seen', !own.seen)} />
            {own.seen && f && list('seen')}
          </section>
        )}
      </div>
      <Foot now={now} note={note} onFoot={onFoot} onWhole={onWhole} />
    </div>
  );
});

function Head({ h, open, onTurn }: { h: NonNullable<ReturnType<typeof headOf>>; open: boolean; onTurn(): void }) {
  return (
    <h2>
      <button className="sw-head" aria-expanded={open} onClick={onTurn}>
        {h.says}
        {h.more.map((m) => (
          <span key={m.says} data-is={m.is || undefined}>
            <span>, </span>
            {m.says}
          </span>
        ))}
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5.5 3.5 10.5 8l-5 4.5" />
        </svg>
      </button>
    </h2>
  );
}

const TICKS: Partial<Record<Row['is'], string>> = { came: 'M2 8.7L6.4 13L14 3.6', failed: 'M3 3L13 13M13 3L3 13', stopped: 'M3 8H13', cut: 'M3 8H13' }; // as on Home

const Line = memo(function Line({ r, group, single, offline, onRow, onSeen }: { r: Row; group: Group; single: boolean; offline: boolean; onRow(r: Row, by: By): void; onSeen(r: Row): void }) {
  const waits = group === 'waits';
  const word = r.word && <b data-is={r.is === 'failed' && r.word === 'Failed' ? 'failed' : undefined}>{r.word}</b>;
  // Alone on its line the time has no comma.
  const beside = waits ? (
    <>
      {word}
      {r.time && <span>, {r.time}</span>}
    </>
  ) : (
    word || r.time
  );
  return (
    <div className="sw-row" data-row={r.key} data-group={group} data-is={r.is} data-new={r.isNew || undefined} data-over={r.over}>
      {waits ? <i className="sw-dot" /> : TICKS[r.is] ? <svg className="sw-tick" viewBox="0 0 16 16" aria-hidden="true"><path d={TICKS[r.is]} /></svg> : <span />}
      <Sign vendor={r.vendor} size={12} />
      <div className="sw-first">
        <button className="sw-open" title={r.title} aria-label={r.label} onClick={(e) => onRow(r, byOf(e))}>
          <span>{single ? r.name : r.project}</span>
        </button>
        {single ? !waits && r.time && <span className="sw-with">{r.time}</span> : <span className="sw-with">{beside}</span>}
        {r.isNew && !offline && (
          <button className="sw-seen" title="Puts it with those that you have seen. The chat gets no message." onClick={() => onSeen(r)}>
            Seen
          </button>
        )}
      </div>
      {!single ? <span className="sw-name">{r.name}</span> : r.word && <span className="sw-name" data-word>{waits && r.time ? `${r.word}, ${r.time}` : r.word}</span>}
    </div>
  );
});

// Who waits never folds. When even the least of all else leaves no room for them, these rows scroll by themselves, whole ones only.
function Waits({ size, all, shown, children }: { size: string; all: number; shown: number; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(all - shown);
  const cut = shown < all;
  const count = () => {
    const el = list.current!;
    const end = el.getBoundingClientRect().bottom;
    setBelow([...el.children].filter((x) => x.getBoundingClientRect().bottom > end + 2).length);
  };
  useLayoutEffect(() => {
    const el = list.current!;
    el.style.maxHeight = '';
    const last = cut && el.children[shown - 1];
    if (last) el.style.maxHeight = `${last.getBoundingClientRect().bottom - el.children[0]!.getBoundingClientRect().top}px`;
    if (cut) count();
  }, [size, cut, shown, all]);
  return (
    <>
      <div className="sw-scroll" ref={list} onScroll={cut ? count : undefined}>
        {children}
      </div>
      {cut && (
        <button className="sw-more" onClick={() => list.current!.scrollBy({ top: list.current!.clientHeight - 40, behavior: 'smooth' })}>
          {below ? `${below} more below` : 'These are all'}
        </button>
      )}
    </>
  );
}

function Foot({ now, note, onFoot, onWhole }: { now: Small; note: string } & Pick<SmallWindowProps, 'onFoot' | 'onWhole'>) {
  if (!now.foot.length && !note) return null;
  return (
    <footer className="sw-foot">
      {note && (
        <button data-is="note" role="status" onClick={(e) => onWhole(byOf(e))}>
          <span>{note}</span>
        </button>
      )}
      {now.foot.map((x) => (
        <button key={x.key} data-is={x.key === 'night' ? 'night' : undefined} title={x.title} onClick={(e) => onFoot(x.key === 'night' ? 'night' : 'settings', byOf(e))}>
          {x.vendor && <Sign vendor={x.vendor} size={12} />}
          <span>{x.text}</span>
        </button>
      ))}
    </footer>
  );
}

/* ---------- how much of it has room ---------- */

const GAP = 18; // over each group (small.css)
const ENDS = { top: 4, rest: 10 };
const LINE = 24; // "5 more"

// Measured once with all of it there, before it is seen, and again only when other rows stand there or the window has another size.
function useFolded(box: { current: HTMLDivElement | null }, now: Small, rows: Record<Group, Row[]>, note: string): [size: string, folded: (Folded & { heads: number }) | null] {
  const [size, setSize] = useState('');
  const [found, setFound] = useState<{ of: string; folded: Folded & { heads: number } } | null>(null);
  const of = JSON.stringify([size, now.offline, now.single, now.needs > 0, now.reads, now.by, note, now.foot.map((x) => x.text), !!now.rows.seen.length, !!now.rows.done.length, !!now.rows.work.length, GROUPS.slice(0, 3).map((g) => rows[g].map((r) => [r.key, r.name, !!r.word]))]);
  useLayoutEffect(() => {
    const el = box.current!;
    const look = () => el.clientWidth && setSize(`${el.clientWidth} ${el.clientHeight}`);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [box, now.empty]);
  useLayoutEffect(() => {
    if (!size || now.empty || found?.of === of) return;
    const el = box.current!;
    const high = (s: string) => [...el.querySelectorAll<HTMLElement>(s)].map((x) => x.offsetHeight);
    const all = (list: number[]) => list.reduce((n, x) => n + x, 0);
    const heads = high('.sw-rest .sw-head, .sw-rest .sw-note');
    const sizes: Sizes = {
      room: el.clientHeight - all(high('.sw-foot')),
      top: ENDS.top + all(high('.sw-top>:is(.sw-head,.sw-note)')),
      heads: all(heads) + GAP * heads.length + ENDS.rest,
      waits: high('[data-group=waits]'),
      done: high('[data-group=done]'),
      work: high('[data-group=work]'),
      by: all(high('.sw-by')),
      more: LINE,
    };
    setFound({ of, folded: { ...foldTo(sizes), heads: sizes.heads } });
  });
  return [size, found?.of === of ? found.folded : null];
}

// While he points into the window, or the keyboard is in it, no row moves. Only while the window has the keys: a pointer that rests
// there while he writes in his editor holds nothing.
function usePoints(box: { current: HTMLDivElement | null }): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let inside = false;
    const look = () => setHeld(inside || (document.hasFocus() && !!box.current?.querySelector(':focus-visible')));
    const at = (on: boolean) => () => {
      if (inside === on) return;
      inside = on;
      look();
    };
    const [comes, leaves] = [at(true), at(false)];
    const later = () => setTimeout(look); // focusout comes before the next one has it
    document.addEventListener('mousemove', comes);
    document.documentElement.addEventListener('mouseleave', leaves);
    addEventListener('blur', leaves);
    addEventListener('blur', later);
    document.addEventListener('focusin', later);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('mousemove', comes);
      document.documentElement.removeEventListener('mouseleave', leaves);
      removeEventListener('blur', leaves);
      removeEventListener('blur', later);
      document.removeEventListener('focusin', later);
      document.removeEventListener('focusout', later);
    };
  }, [box]);
  return held;
}

