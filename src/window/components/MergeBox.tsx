// The step before Finish in the task panel: brings the task's branch into its base, or pushes it when the project has a
// remote. What it shows is read from git again whenever the task or its coder changes, or the window gets the focus.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { KEEP_FIRST } from '../../shared/both';
import type { Chat, CoderJob, FileDiff, Id, MergeChanges, MergeCommits, MergeFile, MergeState, OpenWith, Task, WindowCommandBody } from '../../shared/protocol';
import { fileLine, type OpenLine } from '../openIn';
import type { Model } from '../model';
import type { SameWorkLine } from '../sameWork';
import { taskAsk } from '../trust';
import { TaskTrust } from './Trust';
import { nameOf } from '../../shared/says';
import { ChangeLines } from '../calm/task/ChangeLines';
import { countOf, fileOf, type Comment } from '../calm/task/comments';
import { Loose } from '../calm/task/Note';
import type { Comments } from '../calm/task/useComments';
import { verdictIn } from '../verdict';
import { comesBack, lookRows, stillAt } from '../calm/task/words';
import { baseGone, useMerge } from '../calm/task/useMerge';
import { DiffView } from './chat';
import { RequestButton } from './AllowButton';
import { useCopy } from './Markdown';
import { Actions, Button, Card, Sign } from './parts';

type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;

export const ASK: Record<CoderJob, string> = { commit: 'Ask the implementer to commit', merge: 'Let the implementer resolve it', pull: 'Let the implementer merge them' };

// same: who else changed the same files, to know before the button is pressed.
// onFinish: the task can be closed from here, the main thing to do once its work is in.
export function MergeBox({ model, t, coder, run, same, openWith, onFinish, onChat }: { model: Model; t: Task; coder: Chat | undefined; run: Run; same: readonly SameWorkLine[]; openWith?: OpenWith; onFinish?(): void; onChat(id: Id): void }) {
  const trust = taskAsk(model, model.project(t.projectId));
  const { m, error, doing, cancelling, changed, look, act, cancel } = useMerge(t, coder, run, !trust);
  const ask = (job: CoderJob, label = ASK[job]) => (
    <RequestButton key={`ask ${job}`} requestKey={`${t.id}:ask:${job}`} kind="filled" disabled={!!doing || !coder} title={coder ? `Sends "${coder.name}" a message from you` : 'Open an implementer in this task first'} onPress={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
      {label}
    </RequestButton>
  );
  const again = (
    <Button disabled={!!doing} onClick={() => act('look', { type: 'get_merge', taskId: t.id })}>
      {doing === 'look' ? 'Checking…' : 'Check again'}
    </Button>
  );

  if (t.pair) return <Box same={same} title={KEEP_FIRST} text="It is one of two that build both answers of a question. The buttons to keep one are in the new look." />;
  if (!m && trust) return <TaskTrust ask={trust} run={run} />;
  if (!m) return error ? <p className="note">{error}</p> : null;
  const running = doing === 'merge' || doing === 'push' ? doing : m.running;
  const commits = `${m.commits} commit${m.commits === 1 ? '' : 's'}`;
  if (running) {
    return (
      <Box same={same} title={running === 'merge' ? `Merging ${m.branch} into ${m.base}…` : `Pushing ${m.branch}…`}>
        <RequestButton key="cancel" requestKey={`${t.id}:cancel`} disabled={cancelling} onPress={cancel}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </RequestButton>
      </Box>
    );
  }
  switch (m.step) {
    case 'empty':
      return <Box same={same} title={`Nothing to ${m.way} yet`} text={`${m.branch} has no work of its own.`} />;
    case 'blocked':
      return (
        <Box kept same={same} title={`Cannot ${m.way} yet`} text={`${m.blocker!.text.replace(/^the /, 'The ')}${m.blocker!.items.length ? ':' : '.'}`} files={m.blocker!.items} note={m.blocker!.fix}>
          {m.blocker!.ask && ask(m.blocker!.ask)}
          {again}
        </Box>
      );
    case 'conflict':
      return (
        <Box
          kept
          same={same}
          title={m.unfinished ? `A merge of ${m.base} is not finished` : `${m.branch} conflicts with ${m.base}`}
          text={m.conflicts.length ? 'Both changed the same lines in:' : 'Its conflicts are resolved, but it is not committed.'}
          files={m.conflicts}
          note={`The implementer merges ${m.base} into the task and resolves it. ${m.way === 'merge' ? `${m.base} itself is not touched; then press Merge again.` : 'Then push again.'}`}
        >
          {ask('merge', m.unfinished && !m.conflicts.length ? 'Let the implementer finish it' : undefined)}
          {m.unfinished && (
            <RequestButton key="drop" requestKey={`${t.id}:drop`} disabled={!!doing} title="Drops the merge in the task's worktree, with what was resolved in it" onPress={() => act('ask', { type: 'cancel_merge', taskId: t.id })}>
              Cancel the merge
            </RequestButton>
          )}
        </Box>
      );
    case 'landed':
      return (
        <Box same={same} title={`${m.branch} is in ${m.base}`} text="Finish closes the task when you are done with it.">
          {onFinish && (
            <RequestButton key="finish" requestKey={`${t.id}:finish`} kind="filled" onPress={onFinish}>
              Finish task
            </RequestButton>
          )}
        </Box>
      );
    case 'waits':
    case 'ready':
    case 'pushed': {
      const { rows, more } = lookRows(model, m, t.coderChatId);
      const push = m.way === 'push';
      const conflicts = push && m.conflicts.length > 0;
      const gone = baseGone(t, m);
      return (
        <Box
          same={same}
          title={m.step === 'pushed' ? 'Pushed, in review' : m.step === 'waits' ? stillAt(m.waitsFor.length) : verdictIn(model, t, m).words}
          text={
            m.step === 'pushed'
              ? `All of ${m.branch} is on the remote. The chats stay open for changes; push again after them.`
              : push
                ? `${m.commits ? `${commits} on ${m.branch} to push` : `${m.branch} is not on the remote yet`}. Only this branch is pushed, never by force.`
                : `${commits} on ${m.branch}.${m.behind ? ` ${m.base} went on since: a merge commit on it joins both.` : ''}`
          }
          files={conflicts ? m.conflicts : []}
          note={changed ? `Nothing was ${push ? 'pushed' : 'merged'}: it changed after you looked. This is how it is now.` : undefined}
          filesTitle={`It conflicts with ${m.base} in:`}
          after={
            <>
              {rows.map((r) => (
                <p key={r.id} title={r.under || undefined}>
                  <b>{r.chat ? nameOf(r.chat) : 'A closed chat'}</b> {r.says}{' '}
                  {model.chat(r.id) && (
                    <Button small onClick={() => onChat(r.id)}>
                      Open the chat
                    </Button>
                  )}
                </p>
              ))}
              {more > 0 && <p>and {more} more</p>}
              {m.step === 'waits' && <p className="note">{comesBack(model, m)}</p>}
              {gone && <p>{gone}</p>}
              {push && (m.step === 'pushed' || m.link) && <Copy text={m.link ?? m.branch} note={m.link ? 'Open this page to start the pull request:' : 'Start the pull request from this branch:'} />}
            </>
          }
          below={(m.step === 'ready' || m.step === 'waits') && !gone && <Changes key={`${m.at.head} ${m.at.base}`} t={t} m={m} run={run} openWith={openWith} stale={look} />}
        >
          {m.step === 'ready' && !t.waitsFor?.length && (
            <RequestButton key={m.way} requestKey={`${t.id}:${m.way}:${m.at.head}:${m.at.base}`} kind="filled" disabled={!!doing} onPress={() => act(m.way, { type: push ? 'push_task' : 'merge_task', taskId: t.id, at: m.at })}>
              {push ? 'Push branch' : `Merge into ${m.base}`}
            </RequestButton>
          )}
          {conflicts && m.step !== 'waits' && ask('merge')}
        </Box>
      );
    }
  }
}

const FILES = 8; // shown before "Show all"
const counted = (count: number, what: string) => `${count.toLocaleString('en')} ${what}${count === 1 ? '' : 's'}`;

// What the button brings in. It stands below the button, which so stays where it is while this loads and unfolds.
// comments: his, on its lines; without them it only shows. When the branch or the base goes on, the list and the files that are
// open stand as they were until the new ones are read.
export function Changes({ t, m, run, openWith, stale, comments, onRead }: { t: Task; m: MergeState; run: Run; openWith?: OpenWith; stale: () => void; comments?: Comments; onRead?(c: MergeChanges): void }) {
  const [got, setGot] = useState<{ at: MergeCommits; c: MergeChanges; into?: string } | null>(null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const { head, base } = m.at;
  const into = m.behind && !m.conflicts.length ? m.base : undefined;
  useEffect(() => {
    let gone = false;
    const at = { head, base };
    run({ type: 'get_merge_changes', taskId: t.id, at })
      .then((r) => {
        if (gone) return;
        setError('');
        if (r) {
          setGot({ at, c: r as MergeChanges, into });
          onRead?.(r as MergeChanges);
        } else stale();
      })
      .catch((e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)));
    return () => void (gone = true);
  }, [run, t.id, head, base, into, stale, onRead]);
  const at = got?.at;
  const diff = useCallback(
    (path: string) =>
      run({ type: 'get_merge_diff', taskId: t.id, at: at!, path }).then((r) => {
        if (!r) stale();
        return r as FileDiff | null;
      }),
    [run, t.id, at, stale],
  );
  const { all: kept, writing } = comments ?? { all: NONE, writing: null };
  const every = writing && !kept.some((x) => x.id === writing.id) ? [...kept, writing] : kept;

  if (!got) return <p className="note">{error || 'Reading what it changes…'}</p>;
  const { c } = got;
  const of = new Map<string, Comment[]>();
  const gone: Comment[] = [];
  for (const x of every) {
    const f = fileOf(x, c.files);
    if (f) of.set(f.path, [...(of.get(f.path) ?? []), x]);
    else gone.push(x);
  }
  const fold = c.files.length > FILES + 2;
  // One with a comment, or that he opened, stands there too.
  const files = c.files.map((f, no) => ({ f, no })).filter(({ f, no }) => !fold || all || no < FILES || of.has(f.path) || [f.path, f.from].some((p) => p && comments?.files.has(p)));
  const more = c.commitCount - c.commits.length;
  return (
    <div className="brings">
      <p>{m.way === 'merge' ? `Comes into ${m.base}:` : m.conflicts.length ? `${counted(c.commitCount, 'commit')} since it left ${m.base}:` : `${counted(c.commitCount, 'commit')} that ${m.base}, as last fetched, does not have:`}</p>
      <ul className="cs">
        {c.commits.map((s, i) => (
          <li key={i} title={s}>
            {s}
          </li>
        ))}
        {more > 0 && <li>and {more.toLocaleString('en')} more</li>}
      </ul>
      <p>
        {c.fileCount ? counted(c.fileCount, 'file') : 'No file changes.'}
        {c.fileCount > 0 && (
          <>
            {' '}
            <span className="add">+{c.added}</span> <span className="del">−{c.removed}</span>
          </>
        )}
      </p>
      <ul>
        {files.map(({ f, no }) => (
          <File key={f.path} f={f} open={fileLine(openWith, run, t.id, f.path, { at: got.at, no })} id={comments ? `change ${t.id} ${f.path}` : `merge ${got.at.head} ${got.at.base} ${f.path}`} at={got.at} into={got.into} diff={diff} talk={comments} own={of.get(f.path) ?? NONE} />
        ))}
      </ul>
      {fold && (
        <Button small onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${counted(c.files.length, 'file')}`}
        </Button>
      )}
      {c.fileCount > c.files.length && (all || !fold) && <p className="note">And {counted(c.fileCount - c.files.length, 'more file')}, too many to list here.</p>}
      {comments && gone.map((x) => <Loose key={x.id} c={x} file why="This file is not among the changed ones any more. This is the code you wrote it on." writing={writing?.id === x.id} acts={comments.acts} />)}
    </div>
  );
}
const NONE: readonly Comment[] = [];

interface FileProps {
  f: MergeFile;
  id: string;
  open: OpenLine | null;
  at: MergeCommits;
  into?: string;
  diff: (path: string) => Promise<FileDiff | null>;
  talk?: Comments;
  own: readonly Comment[]; // his comments on it
}

function File({ f, id, open: opens, at, into, diff, talk, own }: FileProps) {
  const [mine, setMine] = useState(false);
  const open = talk ? talk.files.has(f.path) : mine;
  const [got, setGot] = useState<{ d: FileDiff; at: MergeCommits; into?: string } | null>(null);
  const [error, setError] = useState('');
  const none = !f.lines ? 'A binary file: there are no lines to show.' : f.lines.added + f.lines.removed ? '' : `No line of it ${f.kind === 'changed' ? 'changed, only its mode' : f.kind === 'renamed' ? 'changed, only its name' : 'to show: it is empty'}.`;
  const reads = open && !none && got?.at !== at;
  useEffect(() => {
    if (!reads) return;
    let gone = false;
    setError('');
    diff(f.path).then(
      (d) => !gone && d && setGot({ d, at, into }),
      (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => void (gone = true);
  }, [reads, diff, f.path, at, into]);
  const cut = f.path.lastIndexOf('/') + 1;
  const said = own.filter((c) => c.text.trim()).length;
  const d = none ? null : got?.d;
  return (
    <li data-path={f.path} data-from={f.from ?? undefined}>
      <button className="mf" aria-expanded={open} title={f.from ? `${f.from} → ${f.path}` : f.path} onClick={() => (talk ? talk.acts.show(f.path, !open) : setMine(!open))}>
        <span className="p">
          <span>
            <bdi dir="ltr">{f.path.slice(0, cut)}</bdi>
          </span>
          <b>{f.path.slice(cut)}</b>
        </span>
        {said > 0 && <strong>{countOf(said)}</strong>}
        {f.kind !== 'changed' && <em>{f.kind}</em>}
        {f.lines ? (
          <>
            <span className="add">+{f.lines.added}</span>
            <span className="del">−{f.lines.removed}</span>
          </>
        ) : (
          <em>binary</em>
        )}
      </button>
      {open && f.from && <p className="note">Was {f.from}</p>}
      {open && opens && f.kind !== 'deleted' && (
        <Button small title={opens.title} onClick={opens.onPick}>
          {opens.label}
        </Button>
      )}
      {open && !d && <p className="note">{error || none || 'Reading…'}</p>}
      {open && d && (talk ? <ChangeLines id={id} diff={d} file={f} at={got!.at} into={got!.into} comments={own} writing={talk.writing?.id ?? null} acts={talk.acts} /> : <DiffView diff={d} id={id} />)}
      {open && talk && !d && (error || none) && own.map((c) => <Loose key={c.id} c={c} why={none && 'Its lines are not in the change any more. This is the code you wrote it on.'} writing={talk.writing?.id === c.id} acts={talk.acts} />)}
    </li>
  );
}

function Box({ title, same, text, files = [], filesTitle, note, after, below, kept, children }: {
  title: string;
  same: readonly SameWorkLine[];
  text?: string;
  files?: string[];
  filesTitle?: string;
  note?: string;
  after?: ReactNode;
  below?: ReactNode;
  kept?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card className="result" role="status">
      <b>
        {kept && <Sign is="waiting" />}
        {title}
      </b>
      {text && <p>{text}</p>}
      {files.length > 0 && (
        <div className="offer">
          {filesTitle && <p>{filesTitle}</p>}
          <ul>
            {files.map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {note && <p className="note">{note}</p>}
      {after}
      {same.map((s) => (
        <p key={s.key} title={s.files || undefined}>
          {s.text}
        </p>
      ))}
      {children && <Actions>{children}</Actions>}
      {below}
    </Card>
  );
}

function Copy({ text, note }: { text: string; note: string }) {
  const { said, click } = useCopy(text);
  return (
    <>
      <p>{note}</p>
      <p>
        <code className="copied">{text}</code>{' '}
        <Button small onClick={click}>
          {said || 'Copy'}
        </Button>
      </p>
    </>
  );
}
