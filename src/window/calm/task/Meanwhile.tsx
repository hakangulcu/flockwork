// What others did meanwhile at the files of a task: what each line among those that weigh (Points.tsx) opens to, with the ways out. The app only shows it; the user tells the implementer, in a box of its own (TellOf.tsx).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { MergeState, Task } from '../../../shared/protocol';
import type { Run } from '../../components/chat';
import { clock, type Model } from '../../model';
import type { Thing } from '../../side/thing';
import { clashedWith, filesOf, personOf, rowOf, titleOf, type Item } from './meanwhileLines';
import { toGitHub } from './OnGitHub';
import { More } from './Proof';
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

// At a conflict with the base: who changed the same lines, where that is certain; else only that both did.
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

// Once for each press, as soon as its line is there: it comes in sight and takes the keys. first: what the line needs before that; true: it comes
// with the next drawing.
export interface Going {
  key: string; // of the line; another object for each press
}
export function useGoing(list: RefObject<HTMLElement | null>, going: Going | null, first?: (key: string, there: boolean) => boolean): void {
  const taken = useRef<Going | null>(null);
  useLayoutEffect(() => {
    if (!going || taken.current === going || !list.current) return;
    const row = list.current.querySelector<HTMLElement>(`[data-key="${CSS.escape(going.key)}"]`);
    if (first?.(going.key, !!row)) return;
    taken.current = going;
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    row.focus({ preventScroll: true });
  });
}

interface OthersProps {
  model: Model;
  t: Task;
  run: Run;
  x: Item;
  boxed: boolean; // the task conflicts with its base, and the way out stands there
  tells: string | null;
  onTell(): void;
  onGo(t: Thing): void;
}
// What a line of theirs opens to: who and since when, the files and the commits, and the ways out.
export function Others({ model, t, run, x, boxed, tells, onTell, onGo }: OthersProps) {
  const [allFiles, setAllFiles] = useState(false);
  const [allCommits, setAllCommits] = useState(false);
  const says = rowOf(x, t, boxed, { chat: (id) => model.named(id)?.name ?? 'a closed chat', task: (id) => model.task(id)?.name ?? 'that is not in the app any more' });
  const { files, left } = filesOf(x);
  const { base, here } = x;
  const commits = base && (base.commitCount > 1 || base.more) ? base.commits : [];
  const unread = base ? base.commitCount - base.commits.length : 0;
  const page = x.pull ? x.key : base && !commits.length ? base.commits[0]!.key : null;
  const told = (x.pull ?? base)?.told;
  return (
    <div className="t-shares">
      <div className="literal">
        <p>
          <b>{says.who}</b> {says.title}
        </p>
        <p>{says.gist}</p>
        <p className="t-quiet">{says.under}</p>
      </div>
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
            Open the {here.thing.kind === 'task' ? 'branch' : 'chat'}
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
  );
}
