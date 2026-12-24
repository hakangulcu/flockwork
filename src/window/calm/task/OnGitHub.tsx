// What GitHub says of a task's open pull request, in its end (End.tsx): the checks, the reviews, the open comments, and from when
// that is. A press leads to GitHub; the app itself approves, answers and resolves nothing there.
import { useState, type ReactNode } from 'react';
import type { Id, PullComment, PullLate, PullSaid, Task } from '../../../shared/protocol';
import { literal } from '../../../shared/literal';
import { HOW, placeOf, wordsKey } from '../../../shared/pull-words';
import type { Run } from '../../components/chat';
import { clock } from '../../model';
import { Mark } from './Mark';
import { More } from './Proof';
import { checksLine, commentsLine, gistOf, reviewLines, whenLine, type Line } from './pullLines';

const FEW = 3;
const OPEN = 2; // so many comments show without a press

// The page of a check or a comment: the engine knows its address.
export const toGitHub = (run: Run, taskId: Id, part: string) => () => void run({ type: 'open_in', of: { taskId }, what: 'github', part }).catch(() => {});

const Says = ({ text, is }: Line) => (
  <div className="t-tests" data-is={is}>
    {is && <Mark is={is} />}
    <span>{text}</span>
  </div>
);

// others: what stands between what GitHub says and since when that is.
export function OnGitHub({ t, said, late, why, others, run }: { t: Task; said: PullSaid | null; late: PullLate | null; why: string | null; others?: ReactNode; run: Run }) {
  const [allChecks, setAllChecks] = useState(false);
  const [open, setOpen] = useState(false);
  const failed = said?.checks.failed ?? [];
  const comments = said?.comments ?? [];
  const shown = open || comments.length <= OPEN;
  return (
    <>
      {said && <Says {...checksLine(said)} />}
      {failed.length > 0 && (
        <ul className="t-hub">
          {(allChecks ? failed : failed.slice(0, FEW)).map((c) => (
            <li key={c.key}>
              <button className="s-link literal" title="Open it on GitHub" onClick={toGitHub(run, t.id, c.key)}>
                {literal(c.name)}
              </button>{' '}
              <span className="t-quiet">{HOW[c.how]}</span>
            </li>
          ))}
          <More of={failed.length} few={FEW} all={allChecks} onAll={setAllChecks} />
        </ul>
      )}
      {said && reviewLines(said).map((l) => <Says key={l.text} {...l} />)}
      {said && (comments.length > 0 || said.more || said.hidden.includes('comments')) && (
        <>
          {comments.length <= OPEN ? (
            <Says text={commentsLine(said)} />
          ) : (
            <button className="t-tests" aria-expanded={shown} onClick={() => setOpen(!open)}>
              <span className="s-link">{commentsLine(said)}</span>
            </button>
          )}
          {shown && comments.length > 0 && (
            <ul className="t-hub">
              {comments.map((c) => (
                <Comment key={c.key} c={c} given={t.pullGiven?.[wordsKey(c.key)]} onOpen={toGitHub(run, t.id, c.key)} />
              ))}
            </ul>
          )}
        </>
      )}
      {others}
      <p className="t-quiet">{whenLine(said?.at, late, why)}</p>
    </>
  );
}

const Comment = ({ c, given, onOpen }: { c: PullComment; given: string | undefined; onOpen(): void }) => (
  <li>
    <button className="t-one" title="Open it on GitHub" onClick={onOpen}>
      <b className="literal">{literal(c.said[0]!.by)}</b> {gistOf(c)}
    </button>
    <p className="t-quiet">
      <span className="literal">{literal(placeOf(c))}</span>
      {given && `, given at ${clock(given)}`}
    </p>
  </li>
);
