// The areas of the map: a task or the chats outside tasks with their cards, a folded one as a slim line, a suggested task;
// and what an area is from far, one card without its chats.
import { memo, useEffect, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { AllowButton } from '../components/AllowButton';
import { AccountIcon, Button, Chip, IconButton, Sign } from '../components/parts';
import { ToolInput } from '../components/writePreview';
import { Model, alternateModel, freeMoveAccount, inputText, modelLimitLabel, shortPath, wantsTo, writePreview, type Pending, type Shape } from '../model';
import { chatsTitle } from '../taskFold';
import { AgentFoot, AgentTree } from './AgentTray';
import { ChatCard } from './ChatCard';
import type { MapActs } from './MapView';
import type { AreaBox, Rect } from './layout';
import { areaText, saysOf, signOf, stateOf, wantOf, type AreaData, type AreaState, type Talk, type Unfolded } from './scene';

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
      <section className={'area slim' + (picked ? ' picked' : '')} style={place(box)} onContextMenu={(e) => act.areaMenu(e, a)}>
        <button className="stop" data-at={a.key} tabIndex={-1} aria-expanded={false} title={title} onClick={(e) => act.fold(a.key, e.altKey)}>
          <Sign is={state.is} />
          <strong>{a.name}</strong>
          <span>{areaText(model, a, state)}</span>
        </button>
      </section>
    );
  return (
    <section className={'area' + (picked ? ' picked' : '')} style={place(box)} aria-label={a.name} onContextMenu={(e) => act.areaMenu(e, a)}>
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
        return card && card.foot > 0 && <AgentFoot key={c.id} c={c} x={card.fx - box.x} y={card.y + card.h - box.y} w={card.fw} room={card.foot} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} />;
      })}
      {a.chats.map((c) => box.trees[c.id] && <AgentTree key={c.id} c={c} x={box.trees[c.id]!.x - box.x} y={box.trees[c.id]!.y - box.y} box={box.trees[c.id]!} open={props.unfolded[c.id]} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} />)}
      <LastLine {...props} state={state} />
    </section>
  );
}, same);

/* ---------- the last line of an area ---------- */

// What the user can do for the chat that wants something, else what a chat of it wrote to another, and how many are not shown.
function LastLine({ model, a, box, state, talk, talks, showAll, act }: AreaProps & { state: AreaState }) {
  // The chat that has the line keeps it while it wants something: no button changes under the mouse.
  const [at, setAt] = useState<Id | null>(null);
  const c = state.wants.find((x) => x.id === at) ?? state.wants[0];
  const now = c?.id ?? null;
  useEffect(() => setAt(now), [now]);
  const more = state.wants.length - 1;
  const quiet = box.hidden.length;
  return (
    <footer>
      {c ? (
        <>
          {more > 0 && <b>{c.name}</b>}
          <Wants key={c.id} model={model} c={c} act={act} />
          {more > 0 && (
            <Button title={state.wants.map((x) => `${x.name}: ${saysOf(model, x)}`).join('\n')} onClick={() => setAt(state.wants[(state.wants.indexOf(c) + 1) % state.wants.length]!.id)}>
              {more} more
            </Button>
          )}
        </>
      ) : talk ? (
        <button className="talk" title={`${talk.text}${talks ? `\nAnd ${talks} more: choose a chat to see its own` : ''}\nClick to read it`} onClick={() => act.message(talk.message.id)}>
          {talk.text}
        </button>
      ) : !a.chats.length ? (
        <>
          <span className="none">No chats yet</span>
          <Button kind="filled" onClick={() => act.newChat(a.task!.id)}>
            New chat
          </Button>
        </>
      ) : null}
      {a.kind === 'loose' && (quiet > 0 || showAll) && (
        <button className="lnk quiet" title={showAll ? 'Only those in which something happens' : box.hidden.map((id) => model.chat(id)?.name).join('\n')} onClick={() => act.showAll(a.key)}>
          {showAll ? 'Fewer' : `${quiet} ${state.wants.length || state.since === null ? 'more' : 'quiet'}`}
        </button>
      )}
    </footer>
  );
}

function Wants({ model, c, act }: { model: Model; c: Chat; act: MapActs }) {
  const look = (label = 'Look') => <Button onClick={() => act.open(c)}>{label}</Button>;
  switch (wantOf(model, c)) {
    case 'permission': {
      const info = model.infoOf(c);
      const p = info.open[0];
      if (!p) return look();
      return (
        <>
          <AllowButton requestKey={`${c.id}:${p.requestId}`} onAllow={() => act.answer(c, p.requestId, true)} />
          <Button onClick={() => act.answer(c, p.requestId, false)}>Deny</Button>
          <Request key={p.requestId} p={p} of={info.open.length} />
        </>
      );
    }
    case 'question':
      return look(c.found ? 'Look' : 'Answer');
    case 'stuck':
      return (
        <>
          {look()}
          {!c.found && !c.openElsewhere && (
            <Button title="Ends its turn. It keeps what it knew: write to it to go on." onClick={() => act.stop(c)}>
              Stop
            </Button>
          )}
        </>
      );
    case 'crashed':
      return (
        <>
          <Button title="Starts its CLI again; the chat keeps what it knew" onClick={() => act.restart(c)}>
            Restart
          </Button>
          {look()}
        </>
      );
    case 'limit': {
      const next = freeMoveAccount(model, c);
      const alt = c.limitModel ? alternateModel(model, c) : null;
      const what = c.limitModel ? modelLimitLabel(c.limitModel) : null;
      return (
        <>
          {alt && (
            <Button title={`Goes on with ${alt.label} on ${model.account(c.accountId).name}`} onClick={() => act.switchModel(c, alt.id)}>
              Use {alt.label}
            </Button>
          )}
          {next && (
            <Button title={`Moves this chat to ${next.name}${what ? `, where ${what} still has room` : ''}`} onClick={() => act.move(c, next.id)}>
              Move to {next.name}
            </Button>
          )}
          {!alt && !next && <span className="none">No other account free</span>}
          <Button title="Turn on automatic handover in Rules" onClick={() => act.rules(c)}>
            Rules
          </Button>
        </>
      );
    }
    default:
      return look();
  }
}

// What a chat asks to do, in the room there is: of a path its end, where the file's name is. All of it opens over the map
// when the user points at it, and stays after a click.
function Request({ p, of }: { p: Pending; of: number }) {
  const [pinned, setPinned] = useState(false);
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pinned) return;
    const off = (e: MouseEvent) => box.current?.contains(e.target as Node) || setPinned(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPinned(false);
    };
    document.addEventListener('mousedown', off);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', off);
      document.removeEventListener('keydown', key, true);
    };
  }, [pinned]);
  const text = inputText(p.input);
  const path = writePreview(p.tool, p.input)?.path ?? (/^\S*\/\S*$/.test(text) ? text : null);
  return (
    <div className="request" ref={box} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)}>
      <button type="button" aria-expanded={pinned || over} title="Click to keep it open" onClick={() => setPinned(!pinned)}>
        {of > 1 && <span>1 of {of}</span>}
        <code className={path ? 'path' : ''}>
          <bdi>{path ? shortPath(path) : text}</bdi>
        </code>
      </button>
      {(pinned || over) && (
        <div className="ask-pop" role="region" aria-label="Full request">
          <p>
            Wants to {wantsTo(p.tool)}
            {of > 1 ? ` (1 of ${of})` : ''}
          </p>
          <ToolInput tool={p.tool} input={p.input} />
        </div>
      )}
    </div>
  );
}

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
    text: c ? `${c.name}: ${says![0]!.toLowerCase()}${says!.slice(1)}` : a.kind === 'offer' ? 'Suggested' : a.chats.length ? '' : 'No chats yet',
    signs: a.chats.map((x) => signOf(model, x)),
  };
}

// Drawn again only when one of its words or signs is another.
export const FarCard = memo(
  function FarCard({ at, far, rect, area, picked, onOpen }: { at: string; far: Far; rect: Rect; area?: 'full' | 'slim'; picked?: boolean; onOpen(at: string): void }) {
    return (
      <button className={['far-card', area && 'whole', area === 'slim' && 'slim', picked && 'picked'].filter(Boolean).join(' ')} style={place(rect)} data-at={at} tabIndex={-1} onClick={() => onOpen(at)}>
        <Sign is={far.is} />
        <strong>{far.name}</strong>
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
