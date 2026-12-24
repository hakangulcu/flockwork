// What of a pull request goes to the implementer: the failed checks, and the comments that he chooses. All of it stands here as it
// goes, word for word (shared/others.ts). A comment can be chosen once it was in sight to its end, as a command
// that he allows (allowGuard.ts).
import { useEffect, useRef, useState } from 'react';
import type { Chat, PullComment, PullSaid, Task } from '../../../shared/protocol';
import { othersName, othersWords } from '../../../shared/others';
import { GIVE_MAX, HOW, giveWords, lettersOf, placeOf, wordsKey } from '../../../shared/pull-words';
import { isRead } from '../../allowGuard';
import { RequestButton } from '../../components/AllowButton';
import { fits, useRead } from '../../components/WholeRequest';
import type { Run } from '../../components/chat';
import { Actions, Button, Dialog } from '../../components/parts';
import { clock } from '../../model';
import { toGitHub } from './OnGitHub';
import { More } from './Proof';

const FEW = 20;

export function GivePull({ t, to, said, run, onClose }: { t: Task; to: Chat; said: PullSaid; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { failed, key } = said.checks;
  const [withChecks, setWithChecks] = useState(true);
  const [chosen, setChosen] = useState<readonly string[]>([]); // one that changed on GitHub meanwhile has another key: it is not chosen
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const checks = withChecks && failed.length > 0;
  const comments = said.comments.filter((c) => chosen.includes(c.key));
  const none = !checks && !comments.length;
  const much = lettersOf(checks ? failed : [], comments) > GIVE_MAX;
  const name = to.name.length > 40 ? 'the implementer' : to.name;

  const give = async () => {
    setBusy(true);
    setError('');
    try {
      await run({ type: 'give_pull', taskId: t.id, chatId: to.id, checks: checks ? key : null, comments: comments.map((c) => c.key) }, `Sent to ${to.name}`);
      ref.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  // Its keys are not for the side it was opened from: there Escape only leaves the field.
  return (
    <Dialog ref={ref} wide title={`What should ${name} take on?`} onClose={onClose} onKeyDown={(e) => e.stopPropagation()}>
      {failed.length > 0 && (
        <div className="t-give">
          <input type="checkbox" aria-label="The failed checks" checked={withChecks} disabled={busy} onChange={(e) => setWithChecks(e.target.checked)} />
          <div>
            <p>
              <b>{failed.length === 1 ? 'The failed check' : `The ${failed.length} failed checks`}</b>
            </p>
            {failed.map((c) => (
              <p key={c.key} className="t-quiet">
                <button className="s-link literal" title={c.page} onClick={toGitHub(run, t.id, c.key)}>
                  {othersName(c.name)}
                </button>{' '}
                {HOW[c.how]}
              </p>
            ))}
          </div>
        </div>
      )}
      {(all ? said.comments : said.comments.slice(0, FEW)).map((c) => (
        <One key={c.key} c={c} given={t.pullGiven?.[wordsKey(c.key)]} on={chosen.includes(c.key)} off={busy} onSet={(on) => setChosen((was) => (on ? [...was, c.key] : was.filter((k) => k !== c.key)))} onOpen={toGitHub(run, t.id, c.key)} />
      ))}
      <More of={said.comments.length} few={FEW} all={all} onAll={setAll} />
      <div className="t-goes">
        <p className="t-quiet">{none ? 'Choose what goes.' : much ? 'That is too much for one message: choose less.' : 'It gets what you chose, marked as text from GitHub, and these words from you:'}</p>
        {!none && !much && <p>{giveWords(checks, comments.length > 0)}</p>}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <Actions end>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <RequestButton requestKey={[t.id, 'give', to.id, checks && key, ...comments.map((c) => c.key)].join(':')} kind="filled" disabled={busy || none || much} onPress={() => void give()}>
            {busy ? 'Sending…' : `Give to ${name}`}
          </RequestButton>
        </Actions>
      </div>
    </Dialog>
  );
}

function One({ c, given, on, off, onSet, onOpen }: { c: PullComment; given: string | undefined; on: boolean; off: boolean; onSet(on: boolean): void; onOpen(): void }) {
  const [whole, setWhole] = useState(false);
  const [seen, setSeen] = useState(false); // to its end; then nobody has to look any more
  const reading = useRead(seen ? null : { tool: 'comment', input: c.said });
  const read = seen || isRead(reading.read);
  useEffect(() => {
    if (read) setSeen(true);
  }, [read]);
  const cut = !whole && !read && !!reading.read && !fits(reading);
  const [first, ...answers] = c.said;
  const [by, place] = [othersName(first!.by), othersName(placeOf(c))];
  return (
    <div className="t-give">
      <input type="checkbox" aria-label={`The comment of ${by}, ${place}`} title={read ? undefined : 'Read it to its end first'} checked={on} disabled={off || !read} onChange={(e) => onSet(e.target.checked)} />
      <div>
        <p>
          <b className="literal">{by}</b>{' '}
          <span className="t-quiet">
            <span className="literal">{place}</span>
            {given && `, given at ${clock(given)}`}
          </span>{' '}
          <button className="s-link t-quiet" title={c.page} onClick={onOpen}>
            On GitHub
          </button>
        </p>
        <div className="t-said" data-whole={whole || undefined} data-cut={cut || undefined} ref={reading.box} onScroll={reading.look} tabIndex={whole ? 0 : undefined} role="region" aria-label={cut ? 'The first lines of the comment' : 'All of the comment'}>
          <div>
            <p className="literal">{othersWords(first!.text)}</p>
            {answers.map((a, i) => (
              <div key={i}>
                <p className="t-quiet"><span className="literal">{othersName(a.by)}</span> answered</p>
                <p className="literal">{othersWords(a.text)}</p>
              </div>
            ))}
            {c.more > 0 && <p className="t-quiet">{c.more === 1 ? '1 more answer is' : `${c.more} more answers are`} only on GitHub</p>}
          </div>
        </div>
        {cut && (
          <button className="s-link t-more" onClick={() => setWhole(true)}>
            Read all of it to choose it
          </button>
        )}
        {whole && !read && <p className="t-quiet">You can choose it once you have read it to its end.</p>}
      </div>
    </div>
  );
}
