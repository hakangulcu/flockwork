// What stands at the right of a page: one thing, near. It lies over the page's right edge, so that nothing of the page moves.
// off: it is hidden, and stays drawn as it is (side.css).
import { useContext, type KeyboardEvent } from 'react';
import { TaskSide } from '../calm/task/TaskSide';
import { PairSide } from '../both/PairSide';
import { pairOf } from '../both/words';
import { Behind } from '../small/now';
import { AgentSide } from './AgentSide';
import { ChatSide } from './ChatSide';
import { JobSide, JobsSide } from './JobSide';
import { AgentsSide, OlderSide, TeamSide, YouSide } from './ListSide';
import { HeardSide } from './HeardSide';
import { SortSide } from './SortSide';
import { TalkSide } from './TalkSide';
import { ToldSide } from './ToldSide';
import type { SideProps } from './parts';
import { keyOf, type Thing } from './thing';
import './side.css';

export function OpenSide({ thing, off, ...s }: SideProps & { thing: Thing | null; off: boolean }) {
  if (!thing) return null;
  return (
    // Two: Settings makes the outer one inert as it lies over it, and takes that away again. The inner one is only ours.
    <div className="s-all" onKeyDown={leaveField}>
      <div className="s-all" inert={off} data-off={off || undefined}>
        <Shown key={keyOf(thing)} s={s} thing={thing} off={off} />
      </div>
    </div>
  );
}

function Shown({ s, thing, off }: { s: SideProps; thing: Thing; off: boolean }) {
  const behind = useContext(Behind) || off;
  const c = 'chatId' in thing || thing.kind === 'chat' ? s.model.chat(thing.kind === 'chat' ? thing.id : thing.chatId) : undefined;
  switch (thing.kind) {
    case 'chat':
      return c && <ChatSide s={s} thing={thing} c={c} />;
    case 'task': {
      const t = s.model.task(thing.id);
      return t && <Behind value={behind}><TaskSide s={s} thing={thing} t={t} /></Behind>; // nobody sees it: git is not asked for it
    }
    case 'pair': {
      const two = pairOf(s.model, s.model.task(thing.id));
      return two && <PairSide s={s} thing={thing} two={two} />;
    }
    case 'agent':
      return c && <AgentSide s={s} thing={thing} c={c} />;
    case 'job':
      return <JobSide s={s} thing={thing} />;
    case 'jobs':
      return c && <JobsSide s={s} thing={thing} c={c} />;
    case 'team':
      return c && <TeamSide s={s} thing={thing} c={c} />;
    case 'talk':
      return <TalkSide s={s} thing={thing} />;
    case 'told':
      return <ToldSide s={s} thing={thing} />;
    case 'heard':
      return <HeardSide s={s} thing={thing} />;
    case 'you':
      return <YouSide s={s} thing={thing} />;
    case 'sort':
      return <SortSide s={s} thing={thing} />;
    case 'older':
      return <OlderSide s={s} thing={thing} />;
    default:
      return <AgentsSide s={s} thing={thing} />;
  }
}

// Esc in a field that holds words leaves only the field: they stay in it. From an empty one it goes on to App, one step back.
function leaveField(e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !el.matches('textarea, input') || !(el as HTMLTextAreaElement).value || el.closest('.xterm')) return;
  e.preventDefault();
  e.stopPropagation();
  (el.closest('.c-side')?.querySelector<HTMLElement>('.scroll') ?? el).focus({ preventScroll: true });
}
