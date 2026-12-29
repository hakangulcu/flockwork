// The first line of a task: how it stands, in one sentence with its sign, and the one button that is next. It never scrolls. What makes it so
// stands below, in the same order (Points.tsx).
import type { ReactNode } from 'react';
import type { Chat, CoderJob, Id, MergeChanges, Provider, Task } from '../../../shared/protocol';
import { chatsWords } from '../../../shared/others';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
import { Button, Sign } from '../../components/parts';
import type { VerdictButton } from '../../../shared/verdict';
import type { Model } from '../../model';
import { addToDraft } from '../../state/drafts';
import { OpenPull } from '../dialogs/OpenPull';
import { GivePull } from './GivePull';
import { WorkSign } from '../work';
import { Mark } from './Mark';
import { MergeButton } from './MergeButton';
import type { Point } from './weighs';
import type { Head } from './head';
import { useComments } from './useComments';
import type { Finishing } from './useFinish';
import type { Merging } from './useMerge';
import type { Pulling } from './usePull';
import { backDraft, takerOf } from './words';

export interface VerdictProps {
  lit: Provider | null; // whose colour its sign has while it is at work (pieceAtWork)
  model: Model;
  run: Run;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field at the foot; null: nobody can take words now
  head: Head;
  points: readonly Point[];
  merging: Merging;
  pulling: Pulling;
  finishing: Finishing;
  changes: MergeChanges | null; // what the merge brings, once git has said it
  claim: string; // that the tests passed, for the pull request
  giving: boolean; // the box is open that gives it what GitHub said
  onGiving(on: boolean): void;
  onOpen(id: Id): void; // a chat of it
  onBack(): void; // words stand in the field at the foot
}

const JOB = { commit: 'commit', resolve: 'merge', pull: 'pull' } as const satisfies Record<string, CoderJob>;
const SIGN = { tick: 'good', cross: 'bad', ring: 'open' } as const;
export const shortName = (c: Chat | undefined): string => (!c ? 'the implementer' : c.name.length > 24 ? 'its chat' : c.name);

export function Verdict(p: VerdictProps) {
  const { model, run, t, coder, head, merging, pulling, changes, giving, onGiving } = p;
  const { verdict: { words, sign, colour, button }, under } = head;
  const said = [under, head.counts && changes && `${changes.fileCount} ${changes.fileCount === 1 ? 'file' : 'files'} +${changes.added} −${changes.removed}`].filter(Boolean).join(head.counts ? ', ' : '');
  const asked = merging.changed && merging.m;
  return (
    <div className="t-verdict" data-colour={colour} role="status">
      {sign === 'triangle' ? <Sign is="waiting" /> : sign === 'dot' ? <WorkSign is="works" vendor={p.lit} /> : sign ? <Mark is={SIGN[sign]} /> : <span />}
      <div>
        <p className="t-says">{words}</p>
        {asked ? (
          <p className="t-now-is">Nothing was {asked.way === 'push' ? 'pushed' : 'merged'}: it changed after you looked. This is how it is now.</p>
        ) : (
          <p className="t-under" data-line={head.line} title={head.line && under}>
            {head.pull && (
              <>
                <button className="s-link" title={`Open ${head.pull.repo}#${head.pull.number} on GitHub`} onClick={() => void run({ type: 'open_in', of: { taskId: t.id }, what: 'github' }).catch(() => {})}>
                  Pull request {head.pull.number}
                </button>
                {said && ' '}
              </>
            )}
            {said}
          </p>
        )}
      </div>
      {button && (
        <div className="t-next">
          <NextButton {...p} button={button} />
        </div>
      )}
      {giving && !t.pair && pulling.said && coder && <GivePull t={t} to={coder} said={pulling.said} run={run} onClose={() => onGiving(false)} />}
      {pulling.asking && !t.pair && <OpenPull taskId={t.id} first={pulling.asking} onOpen={pulling.open} onClose={() => pulling.setAsking(null)} />}
    </div>
  );
}

function NextButton(p: VerdictProps & { button: VerdictButton }) {
  const { run, t, coder, back, head, points, merging, pulling, finishing: f, button: { is, label, filled }, onBack, onOpen, onGiving } = p;
  const { m, doing, cancelling, act, cancel, look } = merging;
  const { whom, verdict } = head;
  const kind = filled ? 'filled' : 'text';
  switch (is) {
    case 'answer':
    case 'open':
      return (
        whom && (
          <Button kind={kind} onClick={() => onOpen(whom.id)}>
            {label}
          </Button>
        )
      );
    case 'restart':
      return (
        whom && (
          <RequestButton requestKey={`${whom.id}:restart`} kind={kind} title="Start its CLI again. The chat keeps what it knew." onPress={() => void run({ type: 'restart_chat', chatId: whom.id }, `Restarting ${whom.name}`).catch(() => {})}>
            {label}
          </RequestButton>
        )
      );
    case 'move': {
      const to = whom?.move;
      return (
        to && (
          <RequestButton requestKey={`${whom.id}:move:${to.id}`} kind={kind} onPress={() => void run({ type: 'move_chat_account', chatId: whom.id, accountId: to.id }, `Moved ${whom.name} to ${to.name}`).catch(() => {})}>
            Move to {to.name}
          </RequestButton>
        )
      );
    }
    case 'cancel':
      return (
        <RequestButton key="cancel" requestKey={`${t.id}:cancel`} disabled={cancelling} onPress={cancel}>
          {cancelling ? 'Cancelling…' : label}
        </RequestButton>
      );
    case 'finish':
      return (
        <Button kind={kind} title="Asks first, and checks that nothing would be lost" onClick={() => f.setAsking(true)}>
          {label}
        </Button>
      );
    case 'finish again':
      return (
        <RequestButton requestKey={`${t.id}:finish-again`} disabled={f.busy} title="Checks the worktree again and removes it if nothing in it would be lost" onPress={() => f.finish()}>
          {f.busy ? 'Checking…' : label}
        </RequestButton>
      );
    case 'check':
      return (
        <Button disabled={!!doing} onClick={() => (m ? act('look', { type: 'get_merge', taskId: t.id }) : look())}>
          {doing === 'look' ? 'Checking…' : label}
        </Button>
      );
    case 'resolve':
    case 'commit':
    case 'pull': {
      const job = JOB[is];
      const left = is === 'resolve' && m?.unfinished && !m.conflicts.length;
      return (
        <RequestButton key={`ask ${job}`} requestKey={`${t.id}:ask:${job}`} kind={kind} disabled={!!doing || !coder} title={`Sends "${coder?.name}" a message from you`} onPress={() => act('ask', { type: 'ask_coder', taskId: t.id, job }, `Asked ${coder?.name}`)}>
          {left ? label.replace('resolve it', 'finish it') : label}
        </RequestButton>
      );
    }
    case 'send back': {
      const words = failedWords(points); // '': what happened is not read yet
      return (
        back && (
          <RequestButton
            requestKey={`${t.id}:back:${words}`}
            kind={kind}
            disabled={!words}
            title={`Puts it into the field below, to ${back.name}. You send it.`}
            onPress={() => {
              addToDraft(backDraft(t.id, back.id), words);
              onBack();
            }}
          >
            {label}
          </RequestButton>
        )
      );
    }
    case 'give':
      // Without a failed check or a comment the box has nothing to choose, and while it can take no words nobody gets it.
      return pulling.said && (pulling.said.checks.failed.length || pulling.said.comments.length) && coder && back === coder ? (
        <Button kind={kind} title="Shows all of it first" onClick={() => onGiving(true)}>
          {label}
        </Button>
      ) : (
        <PullButton {...p} />
      );
    case 'github':
    case 'open pull':
      return <PullButton {...p} filled={filled} />;
    case 'merge':
    case 'push':
      return m && <MergeButton key={m.way} t={t} m={m} verdict={verdict} merging={merging} />;
  }
}

const MOST = 4;
// For the field at the foot: he sends it as his own, so what a CLI would take in a command for a wish of his is marked as words of a chat.
export function failedWords(points: readonly Point[]): string {
  const all = [...new Set(points.flatMap((p) => (p.of === 'check' && p.weight === 'stops' ? [p.row.text.replace(/\s+/g, ' ')] : [])))];
  const shown = all.slice(0, MOST).map((x) => chatsWords(x.length > 120 ? `${x.slice(0, 120)}…` : x));
  if (!all.length) return '';
  const names = [...shown, ...(all.length > MOST ? [`and ${all.length - MOST} more`] : [])].join(', ');
  return all.length === 1 ? `This check failed: ${names}. Please mend it.` : `These checks failed: ${names}. Please mend them.`;
}

// Below the last point, in a quiet line, what the button above is not because something else comes first: the merge, the push, or the pull request.
export function Anyway(p: VerdictProps): ReactNode {
  const { t, head: { anyway, verdict }, merging } = p;
  const { m } = merging;
  if (!anyway || !m) return null;
  return <p className="t-anyway">{anyway === 'merge' ? <MergeButton key={m.way} t={t} m={m} verdict={verdict} anyway merging={merging} /> : <PullButton {...p} />}</p>;
}

// To the open pull request, to the dialog that opens one, or to GitHub's page that starts one: always the same button, so that the
// keyboard stays on it when GitHub's answer comes. Until then the way to GitHub's page is there. It is not the first thing to do
// while he has comments that are not sent.
function PullButton({ t, run, merging: { m }, pulling: { pull, plan, waits, setAsking }, claim, filled }: VerdictProps & { filled?: boolean }) {
  const comments = useComments(t.id).all.length;
  if (!pull && !m?.link) return null; // no page of GitHub is known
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
