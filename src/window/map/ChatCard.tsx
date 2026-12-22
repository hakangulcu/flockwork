// One chat on the map: whose account it is on, its name, what it does now, its agents, and what it wants from the user. The
// rest is in its hover text and, at a click, in the chat itself.
import { memo } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { accountText } from '../accountWords';
import { Icon, accColor } from '../components/icons';
import { IconButton, Sign } from '../components/parts';
import { Model, clock, foundPlace, jobsText } from '../model';
import { AgentsOf } from './AgentTray';
import type { MapActs } from './MapView';
import { Wants } from './Wants';
import { chatAt } from './words';
import { formIn, formsOf, wordsOf } from './card';
import { signOf } from './scene';

interface CardProps {
  model: Model;
  c: Chat;
  x: number; // from the corner of its area
  y: number;
  w: number;
  h: number;
  open: boolean; // its agents stand in a tree of their own
  picked: boolean;
  fade: boolean; // not of the account the user looks at
  act: MapActs;
}

const same = ({ model: was, ...a }: CardProps, { model, ...b }: CardProps) => (Object.keys(b) as (keyof typeof b)[]).every((k) => a[k] === b[k]) && model.showsSame(was, b.c);

export const ChatCard = memo(function ChatCard({ model, c, x, y, w, h, open, picked, fade, act }: CardProps) {
  const a = model.accountOf(c);
  const form = formIn(formsOf(model, c, open), h);
  const says = wordsOf(model, c, open || !!form.agents);
  const sign = signOf(model, c);
  const need = says.want && (sign === 'crashed' || sign === 'limit' ? 'stuck' : 'needs');
  return (
    <div role="group" aria-label={chatAt(model, c)} className={['chat', need, picked && 'picked', fade && 'fade'].filter(Boolean).join(' ')} style={{ left: x, top: y, width: w, height: h, '--c': accColor(a) } as React.CSSProperties} onContextMenu={(e) => act.menu(e, c)}>
      <button className="stop" data-at={c.id} tabIndex={-1} aria-label={`${c.name}, ${a.name}, ${model.label(c)}`} aria-pressed={picked} title={about(model, c)} onClick={() => act.open(c)} onDoubleClick={() => act.full(c)}>
        <span className="whose">
          <Icon name={a.look.icon} />
          <span>{a.name}</span>
        </span>
        <span className={`name-of n${says.name}`}>
          <Sign is={sign} />
          <strong className={c.unread ? 'unread' : ''}>{c.name}</strong>
          {says.tag === 'beside' && <small>writes code</small>}
        </span>
        {says.tag === 'below' && <small>writes code</small>}
        <span className={`does n${form.lines}`}>
          <span>
            {says.time && <i>{says.time}</i>}
            <span className="says">{says.text}</span>
          </span>
        </span>
      </button>
      {form.agents && <AgentsOf c={c} names={form.agents === 'names'} onAgent={(id: Id) => act.agent(c, id)} onOpen={() => act.foldAgents(c, '')} />}
      {says.want && <Wants model={model} c={c} act={act} />}
      <IconButton small icon="more" label={`More of ${c.name}`} title="More" tabIndex={-1} aria-haspopup="menu" onClick={(e) => act.menu(e, c)} />
    </div>
  );
}, same);

function about(model: Model, c: Chat): string {
  const info = model.infoOf(c);
  const context = model.ctxText(c);
  const manages = model.managed(c.id).length;
  const moved = c.moved && model.now - Date.parse(c.moved.at) < 24 * 60 * 60_000 ? c.moved : null;
  return [
    `${c.name}: ${info.doing}`,
    '',
    [accountText(model, c), model.modelLabel(c), c.effort].filter(Boolean).join(' · '),
    [context, info.jobs > 0 && jobsText(info.jobs), model.heat(c)].filter(Boolean).join(' · '),
    c.isCoder && 'The one chat that answers for the code in this task',
    manages > 0 && `Manages ${manages}`,
    c.found && (c.found === 'command' || c.closedAt ? model.whereFound(c) : `Open in ${foundPlace(c)}`),
    moved && `Moved from ${model.account(moved.fromAccountId).name} at ${clock(moved.at)} (${moved.why === 'limit' ? 'limit reached' : 'moved by you'}, ${moved.mode === 'fork' ? 'session copied' : 'summary'})`,
  ]
    .filter((l) => l !== false && l !== null && l !== undefined)
    .join('\n')
    .replace(/\n{2,}/g, '\n\n');
}
