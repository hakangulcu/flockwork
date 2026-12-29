// What the lines of GitHub among those that weigh (Points.tsx) open to: the checks that failed, and the open comments. A press leads to GitHub; the app itself approves, answers and resolves nothing there.
import { useState } from 'react';
import type { Id, PullComment, PullSaid, Task } from '../../../shared/protocol';
import { literal } from '../../../shared/literal';
import { HOW, placeOf, wordsKey } from '../../../shared/pull-words';
import type { Run } from '../../components/chat';
import { clock } from '../../model';
import { More } from './Proof';
import { checksLine, gistOf } from './pullLines';

const FEW = 5;

// The page of a check or a comment: the engine knows its address.
export const toGitHub = (run: Run, taskId: Id, part: string) => () => void run({ type: 'open_in', of: { taskId }, what: 'github', part }).catch(() => {});

type Give = { to: string; onGive(): void } | false | undefined;
const GiveLink = ({ give }: { give: Give }) =>
  give && (
    <button className="s-link t-to" title="Shows all of it first" onClick={give.onGive}>
      Give to {give.to}…
    </button>
  );

// The checks that failed, each a way to its page.
export function FailedThere({ t, said, give, run }: { t: Task; said: PullSaid; give: Give; run: Run }) {
  const [all, setAll] = useState(false);
  const { failed } = said.checks;
  return (
    <>
      <p>{checksLine(said).text}:</p>
      <ul className="t-hub">
        {(all ? failed : failed.slice(0, FEW)).map((c) => (
          <li key={c.key}>
            <button className="s-link literal" title="Open it on GitHub" onClick={toGitHub(run, t.id, c.key)}>
              {literal(c.name)}
            </button>{' '}
            <span className="t-quiet">{HOW[c.how]}</span>
          </li>
        ))}
      </ul>
      <More of={failed.length} few={FEW} all={all} onAll={setAll} />
      <GiveLink give={give} />
    </>
  );
}

export function Comments({ t, said, give, run }: { t: Task; said: PullSaid; give: Give; run: Run }) {
  return (
    <>
      <ul className="t-hub">
        {said.comments.map((c) => (
          <Comment key={c.key} c={c} given={t.pullGiven?.[wordsKey(c.key)]} onOpen={toGitHub(run, t.id, c.key)} />
        ))}
      </ul>
      <GiveLink give={give} />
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
