// What others did meanwhile at the files of a task: a line or two in its end (End.tsx), beside Merge or Push, and the section that they
// lead to, with the details and the ways out. The app only shows it; the user tells the implementer, in a box of its own (TellOf.tsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Chat, MergeState, Task } from '../../../shared/protocol';
import type { Run } from '../../components/chat';
import { clock, type Model } from '../../model';
import type { Thing } from '../../side/thing';
import { when } from '../../trail';
import { whenOf } from '../parts';
import { baseLine, clashedWith, filesOf, hereOf, inPlace, isBoxed, itemsOf, othersLine, personOf, rowOf, titleOf, underRows, type FootLine, type Item } from './meanwhileLines';
import { Mark } from './Mark';
import { toGitHub } from './OnGitHub';
import { More } from './Proof';
import { TellOf } from './TellOf';
import { takerOf } from './words';
import './meanwhile.css';

const FEW = 5;
const SEE = 'See who and which files';

// The engine looks again when he opens the task and when he comes back to the window; what it finds comes with the task.
export function useMeanwhile(t: Task, run: Run, may: boolean): void {
  const has = may && t.status === 'open' && !!t.worktreePath && !!t.branch;
  const look = useCallback(() => void run({ type: 'get_meanwhile', taskId: t.id }, false).catch(() => {}), [run, t.id]);
  useEffect(() => {
    if (!has) return;
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look, has]);
}

/* ---------- in the end ---------- */

export interface FootLines {
  others: FootLine | null;
  base: FootLine | null;
}

// held: he points at the end. Then only a new conflict comes in, so that no button moves away under him for less.
export function useFootLines(model: Model, t: Task, m: MergeState | null, held: boolean): FootLines {
  const boxed = isBoxed(m);
  const now: FootLines = { others: othersLine(t.meanwhile, hereOf(model, t)), base: m && clashedWith(t.meanwhile?.base, m) ? null : baseLine(t, t.meanwhile?.base, boxed) };
  const was = useRef(now);
  const worse = (['others', 'base'] as const).some((k) => now[k]?.loud && !was.current[k]?.loud);
  const boxedBefore = useRef(boxed);
  const shown = held && !worse && boxedBefore.current === boxed ? was.current : now;
  useLayoutEffect(() => {
    was.current = shown;
    boxedBefore.current = boxed;
  });
  return shown;
}

export const FootLineOf = ({ line, onGo }: { line: FootLine | null; onGo(key: string): void }) =>
  line && (
    <button className="t-tests t-mean" data-quiet={!line.loud || undefined} title={SEE} onClick={() => onGo(line.key)}>
      {line.loud && <Mark is="open" />}
      <span className="literal">{line.text}</span>
    </button>
  );

// In the box of a conflict with the base: who changed the same lines, where that is certain; else the words that stood there before.
export function Clashed({ t, m, before, both, onGo }: { t: Task; m: MergeState; before?: string; both: string; onGo(key: string): void }) {
  const who = clashedWith(t.meanwhile?.base, m);
  if (!who) return <>{both}</>;
  return (
    <>
      {before}
      <button className="s-link literal t-mean-in" title={SEE} onClick={() => onGo(who.key)}>
        {who.name}
      </button>{' '}
      changed the same lines in:
    </>
  );
}

/* ---------- among what he judges ---------- */

export interface Going {
  key: string; // of the row; another object for each press
}
// Once for each press, as soon as the row is there: its section comes to the top, and the row takes the keys. first: what the row
// needs before that; true: it comes with the next drawing.
export function useGoing(section: RefObject<HTMLElement | null>, going: Going | null, first?: (key: string, there: boolean) => boolean): void {
  const taken = useRef<Going | null>(null);
  useLayoutEffect(() => {
    if (!going || taken.current === going || !section.current) return;
    const row = section.current.querySelector<HTMLElement>(`[data-key="${CSS.escape(going.key)}"]`);
    if (first?.(going.key, !!row)) return;
    taken.current = going;
    if (!row) return;
    section.current.scrollIntoView({ block: 'start', behavior: 'instant' });
    row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    row.focus({ preventScroll: true });
  });
}

export function Meanwhile({ model, t, coder, m, run, going, onGo }: { model: Model; t: Task; coder: Chat | undefined; m: MergeState | null; run: Run; going: Going | null; onGo(t: Thing): void }) {
  const ref = useRef<HTMLElement>(null);
  const found = t.meanwhile;
  const items = useMemo(() => itemsOf(found, hereOf(model, t)), [found, model, t]);
  const [held, setHeld] = useState({ points: false, keys: false });
  const was = useRef<string[]>([]);
  const all = inPlace(items, was.current, held.points || held.keys);
  useLayoutEffect(() => {
    was.current = all.map((x) => x.key);
  });
  const [more, setMore] = useState(false);
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const first = useRef<string | undefined>(undefined); // it is open from the start
  first.current ??= all[0]?.key;
  const isOpen = (key: string) => opened[key] ?? key === first.current;
  const [telling, setTelling] = useState<{ key: string; to: Chat } | null>(null);

  useGoing(ref, going, (key, there) => {
    if (there && !isOpen(key)) setOpened((o) => ({ ...o, [key]: true }));
    if (!there) setMore(true); // it is among those that do not show yet
    return !there && !more;
  });

  const to = coder && takerOf(coder, model.infoOf(coder)).to;
  return (
    <>
      {all.length > 0 && (
        <section
          ref={ref}
          className="t-meanwhile"
          onPointerEnter={() => setHeld((h) => ({ ...h, points: true }))}
          onPointerLeave={() => setHeld((h) => ({ ...h, points: false }))}
          onFocus={() => setHeld((h) => ({ ...h, keys: true }))}
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHeld((h) => ({ ...h, keys: false }))}
        >
          <div className="t-h">
            <h3>Meanwhile, in the same files</h3>
          </div>
          {(more ? all : all.slice(0, FEW)).map((x) => (
            <Row
              key={x.key}
              x={x}
              {...{ model, t, run, onGo }}
              boxed={isBoxed(m)}
              open={isOpen(x.key)}
              onOpen={() => setOpened((o) => ({ ...o, [x.key]: !isOpen(x.key) }))}
              tells={to && !(x.base && isBoxed(m)) ? to.name : null}
              onTell={() => to && setTelling({ key: x.key, to })}
            />
          ))}
          <More of={all.length} few={FEW} all={more} onAll={setMore} />
          {found && <p className="t-quiet t-when">{underRows(found, t.baseBranch)}</p>}
        </section>
      )}
      {telling && <TellOf t={t} of={telling.key} to={model.chat(telling.to.id) ?? telling.to} run={run} onClose={() => setTelling(null)} />}
    </>
  );
}

interface RowProps {
  model: Model;
  t: Task;
  run: Run;
  x: Item;
  boxed: boolean; // the box says that the task conflicts with its base, and has the way out
  open: boolean;
  onOpen(): void;
  tells: string | null;
  onTell(): void;
  onGo(t: Thing): void;
}
function Row({ model, t, run, x, boxed, open, onOpen, tells, onTell, onGo }: RowProps) {
  const [allFiles, setAllFiles] = useState(false);
  const [allCommits, setAllCommits] = useState(false);
  const says = rowOf(x, t, boxed, { chat: (id) => model.named(id)?.name ?? 'a closed chat', task: (id) => model.task(id)?.name ?? 'that is gone' });
  const { files, left } = filesOf(x);
  const { base, here } = x;
  const commits = base && (base.commitCount > 1 || base.more) ? base.commits : [];
  const unread = base ? base.commitCount - base.commits.length : 0;
  const page = x.pull ? x.key : base && !commits.length ? base.commits[0]!.key : null;
  const told = (x.pull ?? base)?.told;
  return (
    <div className="t-claim">
      <button className="c-row" data-key={x.key} aria-expanded={open} title={open ? 'Less' : 'Which files'} onClick={onOpen}>
        <time className="c-time" dateTime={x.at} title={when(x.at)}>
          {whenOf(x.at)}
        </time>
        <div className="literal">
          <p>
            <b>{says.who}</b> {says.title}
          </p>
          <p className={x.loud ? undefined : 'c-more'}>{says.gist}</p>
          <p className="c-more">{says.under}</p>
        </div>
      </button>
      {open && (
        <div className="t-rests t-shares">
          {commits.length > 0 && (
            <ul className="t-hub">
              {(allCommits ? commits : commits.slice(0, FEW)).map((c) => (
                <li key={c.key}>
                  <button className="s-link literal" title="Open it on GitHub" onClick={toGitHub(run, t.id, c.key)}>
                    {titleOf(c.text)}
                  </button>{' '}
                  <span className="t-quiet literal">
                    {personOf(c.by)}
                    {c.pull !== null && `, pull request #${c.pull}`}, {clock(c.at)}
                  </span>
                </li>
              ))}
              {(allCommits || commits.length <= FEW) && unread > 0 && <li className="t-quiet">and {base!.more ? 'at least ' : ''}{unread} older</li>}
              <More of={commits.length} few={FEW} all={allCommits} onAll={setAllCommits} />
            </ul>
          )}
          <ul>
            {(allFiles ? files : files.slice(0, FEW)).map((f) => (
              <li key={f.path}>
                <code className="literal">{titleOf(f.path)}</code>
                {f.conflict && <span data-bad>{boxed && base ? 'conflicts' : 'would conflict'}</span>}
                {f.uncommitted && <span>not committed here yet</span>}
              </li>
            ))}
            {(allFiles || files.length <= FEW) && left > 0 && <li className="t-quiet">and {left} more</li>}
          </ul>
          <More of={files.length} few={FEW} all={allFiles} onAll={setAllFiles} />
          <div className="t-ways">
            {page && (
              <button className="s-link" onClick={toGitHub(run, t.id, page)}>
                Open on GitHub
              </button>
            )}
            {here?.thing && (
              <button className="s-link" onClick={() => onGo(here.thing!)}>
                Open the {here.thing.kind === 'task' ? 'task' : 'chat'}
              </button>
            )}
            {!here && tells && (
              <button className="s-link" title="Shows all of it first" onClick={onTell}>
                Tell {tells}
                {told?.same ? ' again' : ''}…
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
