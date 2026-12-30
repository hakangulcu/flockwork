// The end of a task. What Finish asks and what keeps it open stand first on its page, before what weighs; in its foot is only the field that
// sends it back with a sentence, always in one place while what is above it scrolls.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, Task, TrailSummary } from '../../../shared/protocol';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
import { Button } from '../../components/parts';
import { TaskTrust } from '../../components/Trust';
import type { Model } from '../../model';
import { sendDraft, useDraft } from '../../state/drafts';
import type { TrustAsk } from '../../trust';
import { countOf, messageOf } from './comments';
import { useComments } from './useComments';
import type { Finishing } from './useFinish';
import type { Merging } from './useMerge';
import { backDraft, takerOf } from './words';

export const Files = ({ files }: { files: readonly string[] }) =>
  files.length > 0 && (
    <ul>
      {files.map((x) => (
        <li key={x}>
          <code>{x}</code>
        </li>
      ))}
    </ul>
  );

interface StepProps {
  t: Task;
  finishing: Finishing;
}
// It comes into sight when it begins: he pressed in the head, and the page can stand anywhere.
function Say({ name, text, below, children }: { name: string; text?: string; below?: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => void box.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }), []); // void: it may return a promise, which React would take for a clean-up
  return (
    <section ref={box} className="t-end" data-waits role="status">
      <div className="t-where">
        <p className="t-name">{name}</p>
        {text && <p>{text}</p>}
        {below}
      </div>
      <div className="t-do">{children}</div>
    </section>
  );
}

// First on the page: whether he trusts the project, "Finish this branch?", and what kept it. In one of two that build both answers of a question
// only its Keep ends it (both/PairSide.tsx).
export function Steps({ trust, run, ...p }: StepProps & { trust: TrustAsk | null; run: Run }) {
  const { t, finishing: f } = p;
  if (t.status === 'done') return t.worktreePath ? <Done {...p} /> : null;
  return (
    <>
      {trust && <TaskTrust ask={trust} run={run} />}
      {!t.pair && (f.kept ? <Kept {...p} /> : f.asking && <AskFinish {...p} />)}
    </>
  );
}

interface FootProps {
  model: Model;
  run: Run;
  t: Task;
  coder: Chat | undefined; // who writes the code
  lead: Chat | undefined; // takes it back when nobody writes the code
  merging: Merging;
  summary: TrailSummary | null;
  writing?: boolean; // words were put into the field: it takes the keys
  onWriting?(): void; // it has them
}
// One sentence, or his comments on the lines, or both: and the one who wrote the code goes on.
export function SendBack(p: FootProps) {
  const { model, coder, lead } = p;
  const c = coder ?? lead;
  const who = takerOf(c, c ? model.infoOf(c) : null);
  if (!who.to) return who.why ? <p className="t-back t-quiet">{who.why}</p> : null;
  return <Back key={who.to.id} {...p} to={who.to} />;
}

function Back({ model, run, t, summary, merging, to, writing, onWriting }: FootProps & { to: Chat }) {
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
        <span className="t-to" data-along={along || undefined}>{sending ? 'Sending…' : along ? `Send ${countOf(along)} to ${to.name}` : fresh || inBase ? 'Send' : 'Send back'}</span>
      </Button>
    </form>
  );
}

function AskFinish({ t, finishing: f }: StepProps) {
  return (
    <Say name="Finish this branch?" text="First the app checks that nothing would be lost. Then it stops the chats of this branch and removes its worktree. If something is uncommitted, or not pushed or merged, it stays open and you see what. In git the branch stays.">
      <Button disabled={f.busy} onClick={() => f.setAsking(false)}>
        Cancel
      </Button>
      <RequestButton requestKey={`${t.id}:finish`} kind="filled" disabled={f.busy} onPress={() => f.finish()}>
        {f.busy ? 'Checking…' : 'Finish branch'}
      </RequestButton>
    </Say>
  );
}

function Blockers({ t, finishing: { kept, busy, finish } }: StepProps) {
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

function Kept(p: StepProps) {
  const { t, finishing: f } = p;
  return (
    <Say
      name="Not finished: the branch stays open"
      below={
        <>
          <Blockers {...p} />
          <p className="t-quiet">Finish anyway stops its chats and closes it. The worktree and the branch in git stay on this Mac, and you can reopen it.</p>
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

function Done(p: StepProps) {
  return (
    <section className="t-end">
      <div className="t-where">
        <Blockers {...p} />
        <p className="t-quiet">Finish again removes the kept worktree once nothing in it would be lost.</p>
      </div>
    </section>
  );
}
