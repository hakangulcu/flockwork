// One chat on the map: its sign, its name, what it does now and whose account it is on. The rest is in its hover text and,
// at a click, in the chat itself.
import { memo } from 'react';
import type { Chat } from '../../shared/protocol';
import { AccountIcon, IconButton, Sign } from '../components/parts';
import { Model, clock, foundPlace, jobsText } from '../model';
import type { MapActs } from './MapView';
import { CARD_H } from './layout';
import { saysOf, signOf } from './scene';

interface CardProps {
  model: Model;
  c: Chat;
  x: number; // from the corner of its area
  y: number;
  w: number;
  drawn: boolean; // its agents show under it
  picked: boolean;
  own: boolean; // the chosen chat, or one it has a line to
  fade: boolean; // not of the account the user looks at
  act: MapActs;
}

const same = ({ model: was, ...a }: CardProps, { model, ...b }: CardProps) => (Object.keys(b) as (keyof typeof b)[]).every((k) => a[k] === b[k]) && model.showsSame(was, b.c);

export const ChatCard = memo(function ChatCard({ model, c, x, y, w, drawn, picked, own, fade, act }: CardProps) {
  const a = model.account(c.accountId);
  const quiet = ['done', 'new', 'paused'].includes(model.dot(c));
  return (
    <div className={['chat', quiet && 'quiet', picked && 'picked', own && 'own', fade && 'fade'].filter(Boolean).join(' ')} style={{ left: x, top: y, width: w, height: CARD_H }} onContextMenu={(e) => act.menu(e, c)}>
      <button className="stop" data-at={c.id} tabIndex={-1} aria-label={`${c.name}, ${a.name}, ${model.label(c)}`} aria-pressed={picked} title={about(model, c)} onClick={() => act.open(c)} onDoubleClick={() => act.full(c)}>
        <span>
          <Sign is={signOf(model, c)} />
          <strong className={c.unread ? 'unread' : ''}>{c.name}</strong>
        </span>
        <span className="says">{saysOf(model, c, drawn)}</span>
      </button>
      <AccountIcon account={a} />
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
    [model.account(c.accountId).name, model.modelLabel(c), c.effort].filter(Boolean).join(' · '),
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
