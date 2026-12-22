// The areas of the map: a task or the chats outside tasks with their cards, a folded one as a slim line, a suggested task.
import { memo } from 'react';
import type { Id } from '../../shared/protocol';
import { AccountIcon, Button, Chip, IconButton, Sign, Word } from '../components/parts';
import { Model, shortPath } from '../model';
import { chatsTitle } from '../taskFold';
import { AgentTree } from './AgentTray';
import { ChatCard } from './ChatCard';
import type { MapActs } from './MapView';
import type { AreaBox, Rect } from './layout';
import { areaText, howFar, restsSince, stateOf, type AreaData, type Trees } from './scene';

interface AreaProps {
  model: Model;
  a: AreaData;
  box: AreaBox;
  sel: string | null; // the chosen chat of this area, or t:<its task>
  only: Id | null;
  showAll: boolean; // of the quiet chats outside tasks
  ready: string | undefined; // to merge, or to push
  trees: Trees; // the agents that the user unfolded
  starting: boolean; // a suggested task that is being started
  act: MapActs;
}

const sameChats = (was: AreaData, a: AreaData) => was.task === a.task && was.chats.length === a.chats.length && a.chats.every((c, i) => c === was.chats[i]);
const same = ({ model: was, a: wasA, trees: wasT, ...x }: AreaProps, { model, a, trees, ...y }: AreaProps) =>
  a.chats.every((c) => wasT[c.id] === trees[c.id]) &&
  (Object.keys(y) as (keyof typeof y)[]).every((k) => x[k] === y[k]) && sameChats(wasA, a) && a.chats.every((c) => model.showsSame(was, c)) && (!a.task?.suggestedBy || model.app.chats === was.app.chats);

const place = (r: Rect): React.CSSProperties => ({ transform: `translate(${r.x}px,${r.y}px)`, width: r.w, height: r.h });

export const AreaView = memo(function AreaView(props: AreaProps) {
  const { model, a, box, act, sel } = props;
  const state = stateOf(model, a);
  const picked = !!a.task && sel === `t:${a.task.id}`;
  if (a.kind === 'offer') return <Offer {...props} />;
  const title = [a.name, chatsTitle(a.chats, 'here'), a.task?.branch && `Branch ${a.task.branch}`, a.task?.codeBranch && a.task.codeBranch !== a.task.branch && `The code is on ${a.task.codeBranch}: another worktree the coder works in`, a.task?.worktreePath && `Worktree ${shortPath(a.task.worktreePath)}`].filter(Boolean).join('\n');
  if (box.slim)
    return (
      <section className={'area slim' + (picked ? ' picked' : '')} data-area={a.key} style={place(box)} onContextMenu={(e) => act.areaMenu(e, a)}>
        <button className="stop" data-at={a.key} tabIndex={-1} aria-expanded={false} title={title} onClick={(e) => act.fold(a.key, e.altKey)}>
          <Sign is={state.is} />
          <strong>{a.name}</strong>
          <span>{areaText(model, a, state, props.ready)}</span>
        </button>
      </section>
    );
  const { hidden } = box;
  return (
    <section className={'area' + (picked ? ' picked' : '')} data-area={a.key} style={place(box)} aria-label={a.name} onContextMenu={(e) => act.areaMenu(e, a)}>
      <header style={{ height: box.head }}>
        {a.task ? (
          <button className="name" title={`${title}\nClick for its details`} onClick={() => act.task(a.task!.id)}>
            {a.name}
          </button>
        ) : (
          <h2 className="name" title={title}>
            {a.name}
          </h2>
        )}
        {state.word ? (
          <Word is={state.is}>{state.wants.length > 1 ? `${state.wants.length} need you` : state.word}</Word>
        ) : a.task?.merged ? (
          <span className="state" title={`Its work is in ${a.task.baseBranch}. Open the task to finish it.`}>
            Merged
          </span>
        ) : a.task && props.ready ? (
          <Button small kind="filled" title="Opens the task, where you see its changes and merge them" onClick={() => act.task(a.task!.id)}>
            {props.ready}
          </Button>
        ) : (
          a.task && a.chats.length > 0 && <span className="state">{howFar(model, a, state)}</span>
        )}
        <IconButton small icon="more" label={`More of ${a.name}`} title="More" aria-haspopup="menu" onClick={(e) => act.areaMenu(e, a)} />
      </header>
      {a.chats.map((c) => {
        const card = box.cards[c.id];
        return card && <ChatCard key={c.id} model={model} c={c} x={card.x - box.x} y={card.y - box.y} w={card.w} h={card.h} open={!!box.trees[c.id]} picked={sel === c.id} fade={!!props.only && c.accountId !== props.only} act={act} />;
      })}
      {a.chats.map((c) => box.trees[c.id] && props.trees[c.id] && <AgentTree key={c.id} c={c} x={box.trees[c.id]!.x - box.x} y={box.trees[c.id]!.y - box.y} box={box.trees[c.id]!} lines={props.trees[c.id]!.lines} now={model.now} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} onOver={(on) => act.overAgents(c, on)} />)}
      {!a.chats.length ? (
        <footer>
          <span className="none">No chats yet</span>
          <Button small kind="filled" onClick={() => act.newChat(a.task!.id)}>
            New chat
          </Button>
        </footer>
      ) : (
        a.kind === 'loose' &&
        (hidden.length > 0 || props.showAll) && (
          <footer>
            <button className="lnk quiet" title={props.showAll ? 'Only those in which something happens' : hidden.map((id) => model.chat(id)?.name).join('\n')} onClick={() => act.showAll(a.key)}>
              {props.showAll ? 'Fewer' : `${hidden.length} ${hidden.every((id) => restsSince(model, model.chat(id)!) !== null) ? 'quiet' : 'more'} ${hidden.length === 1 ? 'chat' : 'chats'}, show`}
            </button>
          </footer>
        )
      )}
    </section>
  );
}, same);

/* ---------- a suggested task ---------- */

function Offer({ model, a, box, starting, sel, act }: AreaProps) {
  const task = a.task!;
  const by = model.named(task.suggestedBy);
  return (
    <section className={'area suggested' + (sel === `t:${task.id}` ? ' picked' : '')} data-area={a.key} style={place(box)} aria-label={`Suggested task: ${task.name}`} onContextMenu={(e) => act.areaMenu(e, a)}>
      <header>
        <button className="name" title={`${task.name}\nClick for its details`} onClick={() => act.task(task.id)}>
          {task.name}
        </button>
        <Chip>Suggested</Chip>
      </header>
      <p title={task.reason ?? ''}>{task.reason}</p>
      <footer>
        <Button title="Make its worktree and start it" disabled={starting} onClick={() => act.startTask(task.id)}>
          {starting ? 'Starting…' : 'Start'}
        </Button>
        <Button title="Not this task" disabled={starting} onClick={() => act.dismissTask(task.id)}>
          Dismiss
        </Button>
        {by && (
          <span className="by" title={`Suggested by ${by.name}`}>
            <AccountIcon account={model.account(by.accountId)} /> <span>{by.name}</span>
          </span>
        )}
      </footer>
    </section>
  );
}
