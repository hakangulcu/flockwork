// What GitHub says of a task's open pull request, in its end (End.tsx): the checks, the reviews, the open comments, and from when
// that is. A press leads to GitHub; the app itself approves, answers and resolves nothing there.
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Id, PullComment, PullLate, PullSaid, Task } from '../../../shared/protocol';
import { literal } from '../../../shared/literal';
import { HOW, placeOf, wordsKey } from '../../../shared/pull-words';
import type { Run } from '../../components/chat';
import { clock } from '../../model';
import { Mark } from './Mark';
import { checksLine, commentsLine, gistOf, reviewLines, whenLine, type Line } from './pullLines';
import { sentence } from './unheardLines';

const FEW = 3;

// The page of a check or a comment: the engine knows its address.
export const toGitHub = (run: Run, taskId: Id, part: string) => () => void run({ type: 'open_in', of: { taskId }, what: 'github', part }).catch(() => {});

const Says = ({ text, is, children }: Line & { children?: ReactNode }) => (
  <div className="t-tests" data-is={is}>
    {is && <Mark is={is} />}
    <span>
      {text}
      {children}
    </span>
  </div>
);

// others: what stands between what GitHub says and since when that is. give: a link in GitHub's lines, as another button in the end would move
// the others when GitHub answers.
export function OnGitHub({ t, said, late, why, others, give, run }: { t: Task; said: PullSaid | null; late: PullLate | null; why: string | null; others?: ReactNode; give?: { to: string; onGive(): void } | false; run: Run }) {
  const [allChecks, setAllChecks] = useState(false);
  const [open, setOpen] = useState(false);
  const failed = said?.checks.failed ?? [];
  const comments = said?.comments ?? [];
  const more = failed.length - FEW;
  const fold = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (allChecks) fold.current?.scrollIntoView({ block: 'nearest' }); // it moves behind the names, and has the keys
  }, [allChecks]);
  return (
    <>
      {said && (
        <Says {...checksLine(said)}>
          {failed.length > 0 && (
            <span className="t-names">
              :{' '}
              {(allChecks ? failed : failed.slice(0, FEW)).map((c, i) => (
                <Fragment key={c.key}>
                  {i > 0 && ', '}
                  <button className="s-link literal" title={`${sentence(HOW[c.how])} Open it on GitHub`} onClick={toGitHub(run, t.id, c.key)}>
                    {literal(c.name)}
                  </button>
                </Fragment>
              ))}
              {more > 0 && (
                <>
                  {allChecks ? ' ' : ' and '}
                  <button ref={fold} className="s-link" aria-expanded={allChecks} onClick={() => setAllChecks(!allChecks)}>
                    {allChecks ? 'Show fewer' : `${more} more`}
                  </button>
                </>
              )}
            </span>
          )}
        </Says>
      )}
      {said && (
        <div className="t-row">
          {reviewLines(said).map((l) => (
            <Says key={l.text} {...l} />
          ))}
          {comments.length > 0 ? (
            <button className="t-tests" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span className="s-link">{commentsLine(said)}</span>
            </button>
          ) : (
            (said.more || said.hidden.includes('comments')) && <Says text={commentsLine(said)} />
          )}
          {give && (
            <button className="t-tests" title="Shows all of it first" onClick={give.onGive}>
              <span className="s-link t-to">Give to {give.to}…</span>
            </button>
          )}
        </div>
      )}
      {open && comments.length > 0 && (
        <ul className="t-hub">
          {comments.map((c) => (
            <Comment key={c.key} c={c} given={t.pullGiven?.[wordsKey(c.key)]} onOpen={toGitHub(run, t.id, c.key)} />
          ))}
        </ul>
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
