// The end of a task, in the foot of its side: where it stands, the claim about its tests, the one button that is next, and a
// field to send it back with a sentence. All of it stays in one place while what is above it scrolls. When it is too high for that,
// only its words scroll: the buttons and the field stay in sight.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, CoderJob, Id, Task, TrailSummary } from '../../../shared/protocol';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
import { useCopy } from '../../components/Markdown';
import { ASK } from '../../components/MergeBox';
import { Button } from '../../components/parts';
import { TaskTrust } from '../../components/Trust';
import type { Model } from '../../model';
import { OpenPull } from '../dialogs/OpenPull';
import { sendDraft, useDraft } from '../../state/drafts';
import { taskAsk } from '../../trust';
import { verdictIn } from '../../verdict';
import { countOf, messageOf } from './comments';
import { GivePull } from './GivePull';
import { Lookers } from './Lookers';
import { Mark } from './Mark';
import { Clashed, FootLineOf, useFootLines } from './Meanwhile';
import { MergeButton } from './MergeButton';
import { OnGitHub } from './OnGitHub';
import { useComments } from './useComments';
import type { Finishing } from './useFinish';
import { baseGone, hasMerge, type Merging } from './useMerge';
import type { Pulling } from './usePull';
import { SeeTogether } from '../../switches/ways';
import { HeardLines } from './Unheard';
import { backDraft, claimOf, takerOf, testsOf } from './words';

export interface EndProps {
  model: Model;
  run: Run;
  t: Task;
  coder: Chat | undefined; // who writes the code
  lead: Chat | undefined; // takes it back when nobody writes the code
  merging: Merging;
  pulling: Pulling;
  finishing: Finishing;
  summary: TrailSummary | null;
  held?: boolean; // he points at the end
  onOthers(key: string): void; // leads to what others did at the same files
  onHeard(finding: string): void; // leads to what he may not have heard
  onWhy(): void; // opens the fold that says what the app did not read of it
  writing?: boolean; // words were put into the field below: it takes the keys
  onWriting?(): void; // it has them
  onStep(step: string): void;
  onChat(id: Id): void;
}

export function End(p: EndProps) {
  const { t, coder, pulling } = p;
  const [giving, setGiving] = useState(false);
  return (
    <>
      <Where {...p} onGive={() => setGiving(true)} />
      {giving && !t.pair && pulling.said && coder && <GivePull t={t} to={coder} said={pulling.said} run={p.run} onClose={() => setGiving(false)} />}
      {pulling.asking && !t.pair && <OpenPull taskId={t.id} first={pulling.asking} onOpen={pulling.open} onClose={() => pulling.setAsking(null)} />}
    </>
  );
}

function Where(p: EndProps & { onGive(): void }) {
  const { t, finishing: f } = p;
  if (t.pair && t.status !== 'done') return <SendBack {...p} />; // he keeps one of the two before anything is merged, and Keep stands above this (both/PairSide.tsx)
  const asks = t.status !== 'done' && f.asking && !f.kept;
  // What kept it says to commit, merge or push: the buttons for that stay below it.
  return (
    <>
      <div className="t-ends">
        {t.status === 'done' ? (
          <Done {...p} />
        ) : asks ? (
          <AskFinish {...p} />
        ) : (
          <>
            {f.kept && <Kept {...p} />}
            {hasMerge(t) ? (
              <Merge {...p} />
            ) : f.kept ? null : (
              <Say name="It has no branch" text="There is nothing to merge. Finish it when you are done.">
                <FinishButton {...p} />
              </Say>
            )}
          </>
        )}
      </div>
      {t.status !== 'done' && !asks && <SendBack {...p} />}
    </>
  );
}

const Files = ({ files }: { files: readonly string[] }) =>
  files.length > 0 && (
    <ul>
      {files.map((x) => (
        <li key={x}>
          <code>{x}</code>
        </li>
      ))}
    </ul>
  );

// waits: he has to do something before it can go on.
function Say({ name, text, files = [], note, waits, below, children }: { name: ReactNode; text?: ReactNode; files?: string[]; note?: ReactNode; waits?: boolean; below?: ReactNode; children?: ReactNode }) {
  return (
    <section className="t-end" data-waits={waits || undefined} role="status">
      <div className="t-where">
        <p className="t-name">{name}</p>
        <div className="t-words">
          {text && <div>{text}</div>}
          <Files files={files} />
          {note && <p className="t-quiet">{note}</p>}
          {below}
        </div>
      </div>
      {children && <div className="t-do">{children}</div>}
    </section>
  );
}

// Not under a Finish that was refused: Check again is there.
const FinishButton = ({ finishing, filled }: EndProps & { filled?: boolean }) => !finishing.kept && (
  <Button kind={filled ? 'filled' : 'text'} title="Asks first, and checks that nothing would be lost" onClick={() => finishing.setAsking(true)}>
    Finish task
  </Button>
);

function Merge(p: EndProps & { onGive(): void }) {
  const { model, t, coder, summary, merging, pulling, finishing, onStep, onChat, onGive, onOthers, onHeard, onWhy } = p;
  const { m, error, doing, cancelling, changed, act, cancel } = merging;
  const lines = useFootLines(model, t, m, !!p.held);
  const trust = !m && taskAsk(model, model.project(t.projectId));
  if (trust) return <TaskTrust ask={trust} run={p.run} />;
  if (!m) return <Say name={verdictIn(model, t, error ? 'error' : null).words} text={error || undefined} />;
  const running = doing === 'merge' || doing === 'push' ? doing : m.running;
  const push = m.way === 'push';
  const { pull } = pulling;
  const verdict = verdictIn(model, t.pull || !pull ? t : { ...t, pull }, { ...m, running });
  if (running)
    return (
      <Say name={verdict.words} text={m.branch}>
        <RequestButton key="cancel" requestKey={`${t.id}:cancel`} disabled={cancelling} onPress={cancel}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </RequestButton>
      </Say>
    );
  const ask = (job: CoderJob, label = ASK[job], second = false) => (
    <RequestButton key={`ask ${job}`} requestKey={`${t.id}:ask:${job}`} kind={second ? 'text' : 'filled'} disabled={!!doing || !coder} title={coder ? `Sends "${coder.name}" a message from you` : 'Open an implementer in this task first'} onPress={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
      {label}
    </RequestButton>
  );
  // Not while Finish was refused, nor of what is merged already: what others do does not matter there.
  const quiet = !!finishing.kept || !!pulling.pull?.merged;
  const others = !quiet && <FootLineOf line={lines.others} onGo={onOthers} />;
  const inBase = !quiet && <FootLineOf line={lines.base} onGo={onOthers} />;
  const same = (
    <>
      {others}
      {inBase}
    </>
  );
  // Also where Finish was refused: the button is still there.
  const { unheard: setting } = model.app;
  const heard = !pulling.pull?.merged && <HeardLines key={t.id} t={t} held={p.held} never={!p.lead && !!setting && (setting.on || !!setting.fixed)} onGo={onHeard} onWhy={onWhy} />;
  const tests = summary && testsOf(summary);
  const claim = tests && (
    <button className="t-tests" data-is={tests.is} disabled={!tests.step} title={tests.step ? 'See the step' : undefined} onClick={() => tests.step && onStep(tests.step)}>
      <Mark is={tests.is} />
      <span>{tests.text}</span>
    </button>
  );
  const commits = `${m.commits} commit${m.commits === 1 ? '' : 's'}`;
  switch (m.step) {
    case 'empty':
      return <Say name={verdict.words} text={`${m.branch} has no work of its own.`} below={same} />;
    case 'blocked':
      return (
        <Say waits={!coder || !['working', 'starting'].includes(coder.state)} name={verdict.words} text={`${m.blocker!.text.replace(/^the /, 'The ')}${m.blocker!.items.length ? ':' : '.'}`} files={m.blocker!.items} note={m.blocker!.fix} below={same}>
          <Button disabled={!!doing} onClick={() => act('look', { type: 'get_merge', taskId: t.id })}>
            {doing === 'look' ? 'Checking…' : 'Check again'}
          </Button>
          {m.blocker!.ask && ask(m.blocker!.ask)}
        </Say>
      );
    case 'conflict':
      return (
        <Say
          waits
          name={verdict.words}
          text={m.conflicts.length ? <>{m.unfinished && `A merge of ${m.base} is not finished. `}<Clashed t={t} m={m} both="Both changed the same lines in:" onGo={onOthers} /></> : 'Its conflicts are resolved, but it is not committed.'}
          files={m.conflicts}
          note={`The implementer merges ${m.base} into the task and resolves it. ${m.way === 'merge' ? `${m.base} itself is not touched; then press Merge.` : 'Then push again.'}`}
          below={
            <>
              {heard}
              {same}
            </>
          }
        >
          {m.unfinished && (
            <RequestButton key="drop" requestKey={`${t.id}:drop`} disabled={!!doing} title="Drops the merge in the task's worktree, with what was resolved in it" onPress={() => act('ask', { type: 'cancel_merge', taskId: t.id })}>
              Cancel the merge
            </RequestButton>
          )}
          {ask('merge', m.unfinished && !m.conflicts.length ? 'Let the implementer finish it' : undefined)}
        </Say>
      );
    case 'landed':
      return (
        <Say name={verdict.words} text={`It is in ${m.base}. Finish stops its chats and removes its own copy of the code. The branch stays.`}>
          <FinishButton {...p} filled />
        </Say>
      );
    case 'waits':
    case 'ready':
    case 'pushed': {
      const waits = m.step === 'waits'; // no button at all: another one would lie under his pointer when Merge comes back
      const conflicts = push && m.conflicts.length > 0;
      const page = push && m.step === 'pushed';
      const gone = baseGone(t, m);
      const { said, late } = pulling;
      const hub = page && !!(said || late); // what GitHub says takes the place of what the app says of the push
      const gives = hub && !!said && (said.checks.failed.length > 0 || said.comments.length > 0) && !!coder && !!takerOf(coder, model.infoOf(coder)).to;
      const words = pulling.mine ? '' : pulling.mine === false ? 'The pull request was open already, so yours was not sent. ' : 'The pull request may not have the last title and text that you wrote here. ';
      const says = page
        ? pulling.pull?.merged
          ? `The app looks for it in ${t.baseBranch} on the remote. When it is found there, you can finish the task.`
          : `All of it is on the remote. ${words}Its chats stay for changes; push again after them.`
        : push
          ? `${m.commits ? `${commits} to push` : 'Its branch is not on the remote yet'}. Only this branch is pushed, never by force.${pulling.pull && !pulling.pull.merged ? ` It adds to pull request #${pulling.pull.number}.` : ''}`
          : `${commits}.${m.behind ? ` ${m.base} went on since: a merge commit joins both, and no check here has seen that.` : ''}`;
      return (
        <Say
          name={verdict.words}
          text={
            <>
              {page && pull && <p className="t-quiet">{`${said?.draft ? 'Draft pull request' : 'Pull request'} #${pull.number}${pull.merged ? ' was merged' : pulling.sure ? ' is open' : ''}`}</p>}
              <Lookers model={model} m={m} coderId={t.coderChatId} onChat={onChat} />
              {claim}
              {!waits && heard}
              {!hub && (conflicts ? others : same)}
              {hub ? <OnGitHub t={t} said={said} late={late} why={pulling.why} others={conflicts ? others : same} give={gives && { to: coder.name, onGive }} run={p.run} /> : <p className="t-quiet">{says}</p>}
              {hub && words && <p className="t-quiet">{words}</p>}
              {gone && <p>{gone}</p>}
              {conflicts && (
                <p>
                  <Clashed t={t} m={m} before={`It conflicts with ${m.base}. `} both={`It conflicts with ${m.base} in:`} onGo={onOthers} />
                </p>
              )}
            </>
          }
          files={conflicts ? m.conflicts : []}
          note={changed ? `Nothing was ${push ? 'pushed' : 'merged'}: it changed after you looked. This is how it is now.` : undefined}
          below={
            <>
              {page && !m.link && !pulling.pull && <CopyBranch name={m.branch} />}
              {page && !pulling.pull && pulling.why && <p className="t-quiet">{pulling.why}</p>}
              {conflicts && inBase}
              {!page && !waits && <SeeTogether task={t.id} />}
            </>
          }
        >
          {conflicts && !waits && ask('merge', undefined, true)}
          {page && <FinishButton {...p} />}
          {page && (m.link || pulling.pull) && <PullButton {...p} claim={claimOf(tests)} />}
          {!page && !waits && (
            <MergeButton key={m.way} t={t} m={m} verdict={verdict} merging={merging} />
          )}
        </Say>
      );
    }
  }
}

// To the open pull request, to the dialog that opens one, or to GitHub's page that starts one: always the same button, so that the
// keyboard stays on it when GitHub's answer comes. Until then the way to GitHub's page is there. It is not the first thing to do
// while he has comments that are not sent.
function PullButton({ t, run, pulling: { pull, plan, waits, setAsking }, claim }: EndProps & { claim: string }) {
  const comments = useComments(t.id).all.length;
  const is = pull ? 'open' : plan ? 'plan' : 'page';
  const go = () => {
    if (!pull && plan) setAsking({ ...plan, text: [plan.text, claim].filter(Boolean).join('\n\n') });
    else void run({ type: 'open_in', of: { taskId: t.id }, what: 'github' }).catch(() => {});
  };
  return (
    <RequestButton requestKey={`${t.id}:pull:${is}`} kind={comments || (waits && !pull) ? 'text' : 'filled'} title={pull ? `${pull.repo}#${pull.number}` : plan ? undefined : "GitHub's page where a pull request starts"} onPress={go}>
      {{ open: 'Open on GitHub', plan: 'Open pull request…', page: 'Compare on GitHub' }[is]}
    </RequestButton>
  );
}

function CopyBranch({ name }: { name: string }) {
  const { said, click } = useCopy(name);
  return (
    <p>
      Start the pull request from <code>{name}</code>{' '}
      <button className="s-link" onClick={click}>
        {said || 'Copy'}
      </button>
    </p>
  );
}

// One sentence, or his comments on the lines, or both: and the one who wrote the code goes on.
function SendBack(p: EndProps) {
  const { model, coder, lead } = p;
  const c = coder ?? lead;
  const who = takerOf(c, c ? model.infoOf(c) : null);
  if (!who.to) return who.why ? <p className="t-back t-quiet">{who.why}</p> : null;
  return <Back key={who.to.id} {...p} to={who.to} />;
}

function Back({ model, run, t, summary, merging, to, writing, onWriting }: EndProps & { to: Chat }) {
  const draft = backDraft(t.id, to.id);
  const [text, setText] = useDraft(draft, '');
  const [sending, setSending] = useState(false);
  const { all: comments, acts } = useComments(t.id);
  const along = comments.length;
  const name = to.name.length > 24 ? 'its chat' : to.name;
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (!writing || !box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    box.scrollTop = box.scrollHeight;
    onWriting?.();
  }, [writing, onWriting]);
  const fresh = !summary && merging.m?.step === 'empty'; // nothing to send back yet
  const inBase = !!t.merged || merging.m?.step === 'landed'; // the task stays open for more
  const off = (!text.trim() && !along) || sending || model.offline;
  const send = () => {
    if (off) return;
    setSending(true);
    const sent = sendDraft(draft); // the field is empty at once: what he types meanwhile stays, and what was sent does not come back
    const went = along ? acts.send(comments) : null;
    run({ type: 'send', chatId: to.id, text: messageOf(text.trim(), comments) }, `Sent to ${to.name}`)
      .then(
        () => (sent.taken(), went?.taken()),
        () => (sent.refused(), went?.refused()), // as run says: the words come back
      )
      .finally(() => setSending(false));
  };
  return (
    <form
      className="t-back"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        ref={field}
        rows={1}
        value={text}
        aria-label={`What ${to.name} should ${fresh ? 'do' : 'change'}${along ? `; ${countOf(along)} ${along === 1 ? 'goes' : 'go'} along` : ''}`}
        placeholder={along ? `${countOf(along)} ${along === 1 ? 'goes' : 'go'} along. Add a sentence?` : fresh ? `Tell ${name} what to do` : inBase ? `More to change? Tell ${name} what` : `Not right yet? Tell ${name} what to change`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!e.repeat) send();
        }}
      />
      <Button type="submit" kind={along && ['ready', 'waits', 'pushed'].includes(merging.m?.step ?? '') ? 'filled' : 'text'} disabled={off} title={`To ${to.name}`}>
        <span className="t-to" data-along={along || undefined}>{sending ? 'Sending…' : `${along ? `Send ${countOf(along)}` : fresh || inBase ? 'Send' : 'Send back'} to ${to.name}`}</span>
      </Button>
    </form>
  );
}

function AskFinish({ t, finishing: f }: EndProps) {
  return (
    <Say name="Finish this task?" text="First the app checks that nothing would be lost. Then it stops the chats of this task and removes its worktree. If something is uncommitted, or not pushed or merged, the task stays open and you see what. Branches are never deleted.">
      <Button disabled={f.busy} onClick={() => f.setAsking(false)}>
        Cancel
      </Button>
      <RequestButton requestKey={`${t.id}:finish`} kind="filled" disabled={f.busy} onPress={() => f.finish()}>
        {f.busy ? 'Checking…' : 'Finish task'}
      </RequestButton>
    </Say>
  );
}

function Blockers({ t, finishing: { kept, busy, finish } }: EndProps) {
  if (!kept) return null;
  return (
    <>
      {kept.blockers.map((b, i) => (
        <div key={i}>
          <p>
            {b.text.replace(/^the /, 'The ')}
            {b.items.length ? ':' : '.'}
          </p>
          <Files files={b.items} />
          <p className="t-quiet">{b.fix}</p>
        </div>
      ))}
      {kept.ignored.length > 0 && (
        <RequestButton requestKey={`${t.id}:delete:${kept.checkedAt}`} kind="danger" disabled={busy} onPress={() => finish({ deleteIgnored: { entries: kept.ignored, listedAt: kept.checkedAt } })}>
          {busy ? 'Deleting…' : 'Delete these and finish'}
        </RequestButton>
      )}
    </>
  );
}

function Kept(p: EndProps) {
  const { t, finishing: f } = p;
  return (
    <Say
      waits
      name="Not finished: the task stays open"
      below={
        <>
          <Blockers {...p} />
          <p className="t-quiet">Finish anyway stops its chats and closes the task. The worktree and its branch stay on this Mac, and you can reopen it.</p>
        </>
      }
    >
      <RequestButton requestKey={`${t.id}:anyway`} disabled={f.busy} onPress={() => f.finish({ anyway: true })}>
        Finish anyway
      </RequestButton>
      <RequestButton requestKey={`${t.id}:check`} disabled={f.busy} onPress={() => f.finish()}>
        {f.busy ? 'Checking…' : 'Check again'}
      </RequestButton>
    </Say>
  );
}

// The last entry of a done task is what Finish did with its worktree.
function Done(p: EndProps) {
  const { t, finishing: f } = p;
  const last = t.log.at(-1)?.text;
  if (!t.worktreePath) return <Say name="Finished" text={last} />;
  return (
    <Say
      name="Finished, its worktree is still there"
      text={f.kept ? undefined : last}
      below={
        <>
          <Blockers {...p} />
          <p className="t-quiet">Finish again removes the kept worktree once nothing in it would be lost.</p>
        </>
      }
    >
      <RequestButton requestKey={`${t.id}:reopen`} disabled={f.busy} onPress={f.reopen}>
        Reopen task
      </RequestButton>
      <RequestButton requestKey={`${t.id}:finish-again`} disabled={f.busy} title="Checks the worktree again and removes it if nothing in it would be lost" onPress={() => f.finish()}>
        {f.busy ? 'Checking…' : 'Finish again'}
      </RequestButton>
    </Say>
  );
}
