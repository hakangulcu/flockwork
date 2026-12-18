// The step before Finish in the task panel: brings the task's branch into its base, or pushes it when the project has a
// remote. What it shows is read from git again whenever the task or its coder changes, or the window gets the focus.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, CoderJob, MergeState, Task, WindowCommandBody } from '../../shared/protocol';
import { useCopy } from './Markdown';

type Run = (body: WindowCommandBody, done?: string) => Promise<unknown>;

const ASK: Record<CoderJob, string> = { commit: 'Ask the coder to commit', merge: 'Let the coder resolve it', pull: 'Let the coder merge them' };

export function MergeBox({ t, coder, run }: { t: Task; coder: Chat | undefined; run: Run }) {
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
    <button className="btn main" disabled={!!doing || !coder} title={coder ? `Sends "${coder.name}" a message from you` : 'Open a coder chat in this task first'} onClick={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
      {label}
    </button>
  );
  const again = (
    <button className="btn" disabled={!!doing} onClick={() => act('look', { type: 'get_merge', taskId: t.id })}>
      {doing === 'look' ? 'Checking…' : 'Check again'}
    </button>
  );

  if (!m) return error ? <p className="note">{error}</p> : null;
  const running = doing === 'merge' || doing === 'push' ? doing : m.running;
  const commits = `${m.commits} commit${m.commits === 1 ? '' : 's'}`;
  if (running) {
    return (
      <Box title={running === 'merge' ? `Merging ${m.branch} into ${m.base}…` : `Pushing ${m.branch}…`}>
        <button className="btn" disabled={cancelling} onClick={cancel}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </button>
      </Box>
    );
  }
  switch (m.step) {
    case 'empty':
      return <Box title={`Nothing to ${m.way} yet`} text={`${m.branch} has no commit of its own.`} />;
    case 'blocked':
      return (
        <Box kept title={`Cannot ${m.way} yet`} text={`${m.blocker!.text.replace(/^the /, 'The ')}${m.blocker!.items.length ? ':' : '.'}`} files={m.blocker!.items} note={m.blocker!.fix}>
          {m.blocker!.ask && ask(m.blocker!.ask)}
          {again}
        </Box>
      );
    case 'conflict':
      return (
        <Box
          kept
          title={m.unfinished ? `A merge of ${m.base} is not finished` : `${m.branch} conflicts with ${m.base}`}
          text={m.conflicts.length ? 'Both changed the same lines in:' : 'Its conflicts are resolved, but it is not committed.'}
          files={m.conflicts}
          note={`The coder merges ${m.base} into the task and resolves it. ${m.way === 'merge' ? `${m.base} itself is not touched; then press Merge again.` : 'Then push again.'}`}
        >
          {ask('merge', m.unfinished && !m.conflicts.length ? 'Let the coder finish it' : undefined)}
          {m.unfinished && (
            <button className="btn" disabled={!!doing} title="Drops the merge in the task's worktree, with what was resolved in it" onClick={() => act('ask', { type: 'cancel_merge', taskId: t.id })}>
              Cancel the merge
            </button>
          )}
        </Box>
      );
    case 'landed':
      return <Box title={`${m.branch} is in ${m.base}`} text="Finish the task when you are done with it." />;
    case 'ready':
    case 'pushed': {
      const push = m.way === 'push';
      const conflicts = push && m.conflicts.length > 0;
      return (
        <Box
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
        >
          {m.step === 'ready' && (
            <button className="btn main" disabled={!!doing} onClick={() => act(m.way, { type: push ? 'push_task' : 'merge_task', taskId: t.id, at: m.at })}>
              {push ? 'Push branch' : `Merge into ${m.base}`}
            </button>
          )}
          {conflicts && ask('merge')}
        </Box>
      );
    }
  }
}

function Box({ title, text, files = [], filesTitle, note, after, kept, children }: {
  title: string;
  text?: string;
  files?: string[];
  filesTitle?: string;
  note?: string;
  after?: ReactNode;
  kept?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={'result' + (kept ? ' kept' : '')} role="status">
      <b>{title}</b>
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
      {children && <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>{children}</div>}
    </div>
  );
}

function Copy({ text, note }: { text: string; note: string }) {
  const { said, click } = useCopy(text);
  return (
    <>
      <p>{note}</p>
      <p>
        <code style={{ userSelect: 'text' }}>{text}</code>{' '}
        <button className="mini" onClick={click}>
          {said || 'Copy'}
        </button>
      </p>
    </>
  );
}
