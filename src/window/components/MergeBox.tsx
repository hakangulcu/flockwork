// The step before Finish in the task panel: brings the task's branch into its base, or pushes it when the project has a
// remote. What it shows is read from git again whenever the task or its coder changes, or the window gets the focus.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, CoderJob, FileDiff, MergeChanges, MergeFile, MergeState, OpenWith, Task, WindowCommandBody } from '../../shared/protocol';
import { fileLine, type OpenLine } from '../openIn';
import type { SameWorkLine } from '../sameWork';
import { DiffView } from './chat';
import { RequestButton } from './AllowButton';
import { useCopy } from './Markdown';
import { Actions, Button, Card, Sign } from './parts';

type Run = (body: WindowCommandBody, done?: string) => Promise<unknown>;

const ASK: Record<CoderJob, string> = { commit: 'Ask the coder to commit', merge: 'Let the coder resolve it', pull: 'Let the coder merge them' };

// same: who else changed the same files, to know before the button is pressed.
// onFinish: the task can be closed from here, the main thing to do once its work is in.
export function MergeBox({ t, coder, run, same, openWith, onFinish }: { t: Task; coder: Chat | undefined; run: Run; same: readonly SameWorkLine[]; openWith?: OpenWith; onFinish?(): void }) {
  const [m, setM] = useState<MergeState | null>(null);
  const [error, setError] = useState('');
  const [doing, setDoing] = useState<'merge' | 'push' | 'look' | 'ask' | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [changed, setChanged] = useState(false); // the click was refused: not what stands there any more
  const asked = useRef(0); // only the newest answer counts
  const send = useCallback(
    (cmd: WindowCommandBody, ok?: string) => {
      const n = ++asked.current;
      return run(cmd, ok).then((r) => {
        if (n === asked.current && r) setM(r as MergeState);
        return r as MergeState | undefined;
      });
    },
    [run],
  );
  const look = useCallback(() => {
    send({ type: 'get_merge', taskId: t.id })
      .then(() => setError(''))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [send, t.id]);
  useEffect(() => {
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look, t, coder?.state, coder?.stopping]);

  const act = (what: 'merge' | 'push' | 'look' | 'ask', cmd: WindowCommandBody, ok?: string) => {
    setDoing(what);
    setChanged(false);
    send(cmd, ok)
      .then((r) => setChanged('at' in cmd && r?.step === 'ready' && (r.at.head !== cmd.at.head || r.at.base !== cmd.at.base)))
      .catch(() => {}) // said by run, and in the task log
      .finally(() => {
        setDoing(null);
        setCancelling(false);
      });
  };
  const cancel = () => {
    setCancelling(true);
    send({ type: 'cancel_merge', taskId: t.id })
      .catch(() => {})
      .finally(() => setCancelling(false));
  };
  const ask = (job: CoderJob, label = ASK[job]) => (
    <RequestButton key={`ask ${job}`} requestKey={`${t.id}:ask:${job}`} kind="filled" disabled={!!doing || !coder} title={coder ? `Sends "${coder.name}" a message from you` : 'Open a coder chat in this task first'} onPress={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
      {label}
    </RequestButton>
  );
  const again = (
    <Button disabled={!!doing} onClick={() => act('look', { type: 'get_merge', taskId: t.id })}>
      {doing === 'look' ? 'Checking…' : 'Check again'}
    </Button>
  );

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
          note={`The coder merges ${m.base} into the task and resolves it. ${m.way === 'merge' ? `${m.base} itself is not touched; then press Merge again.` : 'Then push again.'}`}
        >
          {ask('merge', m.unfinished && !m.conflicts.length ? 'Let the coder finish it' : undefined)}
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
    case 'ready':
    case 'pushed': {
      const push = m.way === 'push';
      const conflicts = push && m.conflicts.length > 0;
      return (
        <Box
          same={same}
          title={m.step === 'pushed' ? 'Pushed, in review' : `Ready to ${m.way}`}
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
          after={push && (m.step === 'pushed' || m.link) ? <Copy text={m.link ?? m.branch} note={m.link ? 'Open this page to start the pull request:' : 'Start the pull request from this branch:'} /> : null}
          below={m.step === 'ready' && <Changes key={`${m.at.head} ${m.at.base}`} t={t} m={m} run={run} openWith={openWith} stale={look} />}
        >
          {m.step === 'ready' && (
            <RequestButton key={m.way} requestKey={`${t.id}:${m.way}:${m.at.head}:${m.at.base}`} kind="filled" disabled={!!doing} onPress={() => act(m.way, { type: push ? 'push_task' : 'merge_task', taskId: t.id, at: m.at })}>
              {push ? 'Push branch' : `Merge into ${m.base}`}
            </RequestButton>
          )}
          {conflicts && ask('merge')}
        </Box>
      );
    }
  }
}

const FILES = 8; // shown before "Show all"
const counted = (count: number, what: string) => `${count.toLocaleString('en')} ${what}${count === 1 ? '' : 's'}`;

// What the button brings in. It stands below the button, which so stays where it is while this loads and unfolds.
function Changes({ t, m, run, openWith, stale }: { t: Task; m: MergeState; run: Run; openWith?: OpenWith; stale: () => void }) {
  const [c, setC] = useState<MergeChanges | null>(null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const at = useRef(m.at).current; // the key: other commits are another list
  useEffect(() => {
    let gone = false;
    run({ type: 'get_merge_changes', taskId: t.id, at })
      .then((r) => !gone && (r ? setC(r as MergeChanges) : stale()))
      .catch((e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)));
    return () => void (gone = true);
  }, [run, t.id, at, stale]);
  const diff = (path: string) =>
    run({ type: 'get_merge_diff', taskId: t.id, at, path }).then((r) => {
      if (!r) stale();
      return r as FileDiff | null;
    });

  if (!c) return <p className="note">{error || 'Reading what it changes…'}</p>;
  const fold = c.files.length > FILES + 2;
  const files = fold && !all ? c.files.slice(0, FILES) : c.files;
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
        {files.map((f, no) => (
          <File key={f.path} f={f} open={fileLine(openWith, run, t.id, f.path, { at, no })} id={`merge ${at.head} ${at.base} ${f.path}`} diff={diff} />
        ))}
      </ul>
      {fold && (
        <Button small onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${counted(c.files.length, 'file')}`}
        </Button>
      )}
      {c.fileCount > c.files.length && (all || !fold) && <p className="note">And {counted(c.fileCount - c.files.length, 'more file')}, too many to list here.</p>}
    </div>
  );
}

function File({ f, id, open: opens, diff }: { f: MergeFile; id: string; open: OpenLine | null; diff: (path: string) => Promise<FileDiff | null> }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<FileDiff | null>(null);
  const [error, setError] = useState('');
  const none = !f.lines ? 'A binary file: there are no lines to show.' : f.lines.added + f.lines.removed ? '' : `No line of it ${f.kind === 'changed' ? 'changed, only its mode' : f.kind === 'renamed' ? 'changed, only its name' : 'to show: it is empty'}.`;
  const click = () => {
    setOpen(!open);
    setError('');
    if (!open && !d && !none) diff(f.path).then(setD, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const cut = f.path.lastIndexOf('/') + 1;
  return (
    <li>
      <button className="mf" aria-expanded={open} title={f.from ? `${f.from} → ${f.path}` : f.path} onClick={click}>
        <span className="p">
          <span>
            <bdi dir="ltr">{f.path.slice(0, cut)}</bdi>
          </span>
          <b>{f.path.slice(cut)}</b>
        </span>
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
      {open && (d ? <DiffView diff={d} id={id} /> : <p className="note">{error || none || 'Reading…'}</p>)}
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
