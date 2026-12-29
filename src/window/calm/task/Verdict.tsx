// The first line of a task: how it stands, in one sentence with its sign, and the one button that is next. It never scrolls. What makes it so
// stands below, in the same order (Points.tsx).
import type { ReactNode } from 'react';
import type { Chat, CoderJob, MergeChanges, Task } from '../../../shared/protocol';
import { chatsWords } from '../../../shared/others';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
import { Button, Sign } from '../../components/parts';
import type { Model } from '../../model';
import { addToDraft } from '../../state/drafts';
import { OpenPull } from '../dialogs/OpenPull';
import { GivePull } from './GivePull';
import { Mark } from './Mark';
import { MergeButton } from './MergeButton';
import type { Point } from './weighs';
import type { Next, Stand } from './stand';
import { useComments } from './useComments';
import type { Finishing } from './useFinish';
import type { Merging } from './useMerge';
import type { Pulling } from './usePull';
import { backDraft, takerOf } from './words';

export interface VerdictProps {
  model: Model;
  run: Run;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field at the foot; null: nobody can take words now
  stand: Stand;
  points: readonly Point[];
  merging: Merging;
  pulling: Pulling;
  finishing: Finishing;
  changes: MergeChanges | null; // what the merge brings, once git has said it
  claim: string; // that the tests passed, for the pull request
  giving: boolean; // the box is open that gives it what GitHub said
  onGiving(on: boolean): void;
  onBack(): void; // words stand in the field at the foot
}

const JOB: Record<CoderJob, string> = { commit: 'commit', merge: 'resolve it', pull: 'merge them' };
export const shortName = (c: Chat | undefined): string => (!c ? 'the implementer' : c.name.length > 24 ? 'its chat' : c.name);

export function Verdict(p: VerdictProps) {
  const { model, run, t, coder, stand, merging, pulling, changes, giving, onGiving } = p;
  const { is, words, under } = stand;
  const said = [under, stand.counts && changes && `${changes.fileCount} ${changes.fileCount === 1 ? 'file' : 'files'} +${changes.added} −${changes.removed}`].filter(Boolean).join(stand.counts ? ', ' : '');
  const asked = merging.changed && merging.m;
  return (
    <div className="t-verdict" data-is={is} role="status">
      {is === 'asks' ? <Sign is="waiting" /> : is === 'works' ? <i className="t-works" /> : is ? <Mark is={is} /> : <span />}
      <div>
        <p className="t-says">{words}</p>
        {asked ? (
          <p className="t-now-is">Nothing was {asked.way === 'push' ? 'pushed' : 'merged'}: it changed after you looked. This is how it is now.</p>
        ) : (
          <p className="t-under">
            {stand.pull && (
              <>
                <button className="s-link" title={`Open ${stand.pull.repo}#${stand.pull.number} on GitHub`} onClick={() => void run({ type: 'open_in', of: { taskId: t.id }, what: 'github' }).catch(() => {})}>
                  Pull request {stand.pull.number}
                </button>
                {said && ' '}
              </>
            )}
            {said}
          </p>
        )}
      </div>
      {stand.next && (
        <div className="t-next">
          <NextButton {...p} next={stand.next} onGive={() => onGiving(true)} />
        </div>
      )}
      {giving && !t.pair && pulling.said && coder && <GivePull t={t} to={coder} said={pulling.said} run={run} onClose={() => onGiving(false)} />}
      {pulling.asking && !t.pair && <OpenPull taskId={t.id} first={pulling.asking} onOpen={pulling.open} onClose={() => pulling.setAsking(null)} />}
    </div>
  );
}

function NextButton(p: VerdictProps & { next: Next; onGive(): void }) {
  const { t, coder, back, stand, points, merging, finishing: f, next, onBack, onGive } = p;
  const { m, doing, cancelling, act, cancel, look } = merging;
  const kind = next.filled ? 'filled' : 'text';
  switch (next.does) {
    case 'cancel':
      return (
        <RequestButton key="cancel" requestKey={`${t.id}:cancel`} disabled={cancelling} onPress={cancel}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </RequestButton>
      );
    case 'finish':
      return (
        <Button kind={kind} title="Asks first, and checks that nothing would be lost" onClick={() => f.setAsking(true)}>
          Finish task
        </Button>
      );
    case 'finish again':
      return (
        <RequestButton requestKey={`${t.id}:finish-again`} disabled={f.busy} title="Checks the worktree again and removes it if nothing in it would be lost" onPress={() => f.finish()}>
          {f.busy ? 'Checking…' : 'Finish again'}
        </RequestButton>
      );
    case 'check':
      return (
        <Button disabled={!!doing} onClick={() => (m ? act('look', { type: 'get_merge', taskId: t.id }) : look())}>
          {doing === 'look' ? 'Checking…' : 'Check again'}
        </Button>
      );
    case 'ask': {
      const job = next.job!;
      const left = job === 'merge' && m?.unfinished && !m.conflicts.length;
      return (
        <RequestButton key={`ask ${job}`} requestKey={`${t.id}:ask:${job}`} kind={kind} disabled={!!doing || !coder} title={coder ? `Sends "${coder.name}" a message from you` : 'Open an implementer in this task first'} onPress={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
          Let {shortName(coder)} {left ? 'finish it' : JOB[job]}
        </RequestButton>
      );
    }
    case 'back': {
      const words = failedWords(points);
      return (
        <RequestButton
          requestKey={`${t.id}:back:${words}`}
          kind={kind}
          title={`Puts it into the field below, to ${back!.name}. You send it.`}
          onPress={() => {
            addToDraft(backDraft(t.id, back!.id), words);
            onBack();
          }}
        >
          Send back…
        </RequestButton>
      );
    }
    case 'give':
      return (
        <Button kind={kind} title="Shows all of it first" onClick={onGive}>
          Give to {shortName(coder)}…
        </Button>
      );
    case 'pull':
      return <PullButton {...p} filled={next.filled} />;
    case 'merge':
      return m && <MergeButton key={m.way} t={t} m={m} quiet={!next.filled} says={stand.words} merging={merging} />;
  }
}

const MOST = 4;
// For the field at the foot: he sends it as his own, so what a CLI would take in a command for a wish of his is marked as words of a chat.
export function failedWords(points: readonly Point[]): string {
  const all = [...new Set(points.flatMap((p) => (p.of === 'check' && p.weight === 'stops' ? [p.row.text.replace(/\s+/g, ' ')] : [])))];
  const shown = all.slice(0, MOST).map((x) => chatsWords(x.length > 120 ? `${x.slice(0, 120)}…` : x));
  const names = [...shown, ...(all.length > MOST ? [`and ${all.length - MOST} more`] : [])].join(', ');
  return all.length === 1 ? `This check failed: ${names}. Please mend it.` : `These checks failed: ${names}. Please mend them.`;
}

// Below the last point, in a quiet line, what the button above is not because something else comes first: the merge, the push, or the pull request.
export function Anyway(p: VerdictProps): ReactNode {
  const { t, stand, merging } = p;
  const { m } = merging;
  if (!stand.anyway || !m) return null;
  return <p className="t-anyway">{stand.anyway === 'merge' ? <MergeButton key={m.way} t={t} m={m} quiet anyway says={stand.words} merging={merging} /> : <PullButton {...p} />}</p>;
}

// To the open pull request, to the dialog that opens one, or to GitHub's page that starts one: always the same button, so that the
// keyboard stays on it when GitHub's answer comes. Until then the way to GitHub's page is there. It is not the first thing to do
// while he has comments that are not sent.
function PullButton({ t, run, pulling: { pull, plan, waits, setAsking }, claim, filled }: VerdictProps & { filled?: boolean }) {
  const comments = useComments(t.id).all.length;
  const is = pull ? 'open' : plan ? 'plan' : 'page';
  const go = () => {
    if (!pull && plan) setAsking({ ...plan, text: [plan.text, claim].filter(Boolean).join('\n\n') });
    else void run({ type: 'open_in', of: { taskId: t.id }, what: 'github' }).catch(() => {});
  };
  return (
    <RequestButton requestKey={`${t.id}:pull:${is}`} kind={!filled || comments || (waits && !pull) ? 'text' : 'filled'} title={pull ? `${pull.repo}#${pull.number}` : plan ? undefined : "GitHub's page where a pull request starts"} onPress={go}>
      {{ open: 'Open on GitHub', plan: 'Open pull request…', page: 'Compare on GitHub' }[is]}
    </RequestButton>
  );
}
