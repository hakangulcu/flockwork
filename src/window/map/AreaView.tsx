// The areas of the map: a task or the chats outside tasks with their cards, a folded one as a slim line, a suggested task;
// and what an area is from far, one card without its chats.
import { memo } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { AccountIcon, Button, Chip, IconButton, Sign } from '../components/parts';
import { Model, shortPath, type Shape } from '../model';
import { chatsTitle } from '../taskFold';
import { AgentFoot, AgentTree } from './AgentTray';
import { ChatCard } from './ChatCard';
import { LastLine } from './LastLine';
import type { MapActs } from './MapView';
import type { AreaBox, Rect } from './layout';
import { areaText, saysOf, signOf, stateOf, type AreaData, type Talk, type Unfolded } from './scene';

interface AreaProps {
  model: Model;
  a: AreaData;
  box: AreaBox;
  talk: Talk | undefined; // told in its last line
  talks: number; // how many more
  sel: string | null; // the chosen chat of this area, or t:<its task>
  own: readonly Id[]; // the chosen chat, and those it has a line to
  only: Id | null;
  showAll: boolean; // of the quiet chats outside tasks
  byHand: boolean; // the user opened it
  ready: string | undefined; // to merge, or to push
  unfolded: Unfolded;
  starting: boolean; // a suggested task that is being started
  act: MapActs;
}

const sameChats = (was: AreaData, a: AreaData) => was.task === a.task && was.chats.length === a.chats.length && a.chats.every((c, i) => c === was.chats[i]);
const same = ({ model: was, a: wasA, talk: wasTalk, ...x }: AreaProps, { model, a, talk, ...y }: AreaProps) =>
  (Object.keys(y) as (keyof typeof y)[]).every((k) => x[k] === y[k]) &&
  sameChats(wasA, a) &&
  wasTalk?.message === talk?.message &&
  wasTalk?.text === talk?.text &&
  a.chats.every((c) => model.showsSame(was, c)) &&
  (!a.task?.suggestedBy || model.app.chats === was.app.chats);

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
  return (
    <section className={'area' + (picked ? ' picked' : '')} data-area={a.key} style={place(box)} aria-label={a.name} onContextMenu={(e) => act.areaMenu(e, a)}>
      <header>
        {a.task ? (
          <button className="name" title={`${title}\nClick for its details`} onClick={() => act.task(a.task!.id)}>
            {a.name}
          </button>
        ) : (
          <h2 className="name" title={title}>
            {a.name}
          </h2>
        )}
        <span className={'more' + (props.byHand ? ' on' : '')}>
          <Button title="One line for all of it (Option+click: every task)" aria-expanded onClick={(e) => act.fold(a.key, e.altKey)}>
            Fold
          </Button>
          {a.task && <IconButton icon="more" label={`More of ${a.name}`} title="More" aria-haspopup="menu" onClick={(e) => act.areaMenu(e, a)} />}
        </span>
        {state.word ? <Chip is={state.is}>{state.word}</Chip> : a.task?.merged ? <Chip title={`Its work is in ${a.task.baseBranch}. Open the task to finish it.`}>Merged</Chip> : null}
      </header>
      {a.chats.map((c) => {
        const card = box.cards[c.id];
        if (!card) return null;
        const drawn = card.foot > 0 || !!box.trees[c.id];
        return (
          <ChatCard key={c.id} model={model} c={c} x={card.x - box.x} y={card.y - box.y} w={card.w} drawn={drawn} picked={sel === c.id} own={props.own.includes(c.id)} fade={!!props.only && c.accountId !== props.only} act={act} />
        );
      })}
      {a.chats.map((c) => {
        const card = box.cards[c.id];
        // Unfolded they stand in their tree alone; their place here stays free for when it folds.
        return card && card.foot > 0 && !box.trees[c.id] && <AgentFoot key={c.id} c={c} x={card.fx - box.x} y={card.y + card.h - box.y} w={card.fw} room={card.foot} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} />;
      })}
      {a.chats.map((c) => box.trees[c.id] && <AgentTree key={c.id} c={c} x={box.trees[c.id]!.x - box.x} y={box.trees[c.id]!.y - box.y} box={box.trees[c.id]!} open={props.unfolded[c.id]} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} />)}
      <LastLine model={model} a={a} state={state} hidden={box.hidden} talk={props.talk} talks={props.talks} showAll={props.showAll} act={act} />
    </section>
  );
}, same);

/* ---------- a suggested task ---------- */

function Offer({ model, a, box, starting, sel, act }: AreaProps) {
  const task = a.task!;
  const by = model.named(task.suggestedBy);
  return (
    <section className={'area suggested' + (sel === `t:${task.id}` ? ' picked' : '')} style={place(box)} aria-label={`Suggested task: ${task.name}`}>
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

/* ---------- from far ---------- */

export interface Far {
  is: Shape;
  name: string;
  task?: string; // that a chat works on
  text: string; // what it wants, else '': then the signs of its chats show
  signs: Shape[];
}

export function farOf(model: Model, a: AreaData): Far {
  const s = stateOf(model, a);
  const c = s.wants[0];
  const says = c && saysOf(model, c);
  return {
    is: s.is,
    name: a.name,
    text: c ? `${c.name}: ${says![0]!.toLowerCase()}${says!.slice(1)}` : a.kind === 'offer' ? 'Suggested' : !a.chats.length ? 'No chats yet' : s.failed ? areaText(model, a, s) : '',
    signs: a.chats.map((x) => signOf(model, x)),
  };
}

export const farChat = (model: Model, c: Chat, a: AreaData): Far => ({ is: signOf(model, c), name: c.name, task: a.task?.name, text: saysOf(model, c), signs: [] });

// Drawn again only when one of its words or signs is another.
export const FarCard = memo(
  function FarCard({ at, far, rect, area, picked, onOpen }: { at: string; far: Far; rect: Rect; area?: 'full' | 'slim'; picked?: boolean; onOpen(at: string): void }) {
    return (
      <button className={['far-card', area && 'whole', area === 'slim' && 'slim', picked && 'picked'].filter(Boolean).join(' ')} style={place(rect)} data-at={at} tabIndex={-1} onClick={() => onOpen(at)}>
        <Sign is={far.is} />
        <strong>
          {far.name}
          {far.task && <span>{far.task}</span>}
        </strong>
        <span className="says">
          {far.text ||
            far.signs.map((s, i) => (
              <Sign key={i} is={s} />
            ))}
        </span>
      </button>
    );
  },
  (a, b) => a.at === b.at && a.area === b.area && a.picked === b.picked && a.onOpen === b.onOpen && JSON.stringify([a.far, a.rect]) === JSON.stringify([b.far, b.rect]),
);
