// The map seen from far, where the text of the cards would be too small to read: an area says its name, how far it is, whose
// accounts work in it and what its chats are called, in text that keeps its size on the screen. What has no room is left out
// line by line, never cut. And the cards on the map of all projects.
import { memo } from 'react';
import type { Chat } from '../../shared/protocol';
import { Icon, accColor, shortName } from '../components/icons';
import { Sign } from '../components/parts';
import { Model, type Shape } from '../model';
import type { Rect } from './layout';
import { areaText, howFar, saysOf, signOf, stateOf, wantOf, type AreaData } from './scene';

const place = (r: Rect): React.CSSProperties => ({ transform: `translate(${r.x}px,${r.y}px)`, width: r.w, height: r.h });

export interface FarSight {
  name: string;
  is: Shape;
  text: string;
  need: 'needs' | 'stuck' | null;
  accounts: { id: string; name: string; icon: Parameters<typeof Icon>[0]['name']; color: string; n: number }[];
  chats: { id: string; name: string; is: Shape }[]; // those that need the user first
}

export function sightOf(model: Model, a: AreaData, ready: string | undefined): FarSight {
  const s = stateOf(model, a);
  const chats = [...s.wants, ...a.chats.filter((c) => !wantOf(model, c))];
  const used = model.accounts.filter((x) => chats.some((c) => c.accountId === x.id));
  return {
    name: a.name,
    is: a.kind === 'offer' ? 'new' : s.is,
    text: a.kind === 'offer' ? 'Suggested' : s.wants.length > 1 ? `${s.wants.length} need you` : s.word || (a.task?.merged ? 'Merged' : (ready ?? howFar(model, a, s))),
    need: s.wants.length ? (s.is === 'waiting' ? 'needs' : 'stuck') : null,
    accounts: used.map((x) => ({ id: x.id, name: shortName(x, model.accounts), icon: x.look.icon, color: accColor(x), n: chats.filter((c) => c.accountId === x.id).length })),
    chats: chats.map((c) => ({ id: c.id, name: c.name, is: signOf(model, c) })),
  };
}

// Drawn again only when one of its words or signs is another.
export const FarArea = memo(
  function FarArea({ at, sight, rect, slim, picked, onOpen }: { at: string; sight: FarSight; rect: Rect; slim: boolean; picked: boolean; onOpen(at: string): void }) {
    return (
      <button className={['far-area', slim && 'slim', sight.need, picked && 'picked'].filter(Boolean).join(' ')} style={place(rect)} data-at={at} tabIndex={-1} onClick={() => onOpen(at)}>
        <span className="same-size">
          <span>
            <strong>{sight.name}</strong>
            <span className="how">
              <Sign is={sight.is} />
              <span>{sight.text}</span>
            </span>
            <span className="who">
              {sight.accounts.map((x) => (
                <span key={x.id} style={{ '--c': x.color } as React.CSSProperties}>
                  <Icon name={x.icon} />
                  {x.name} {x.n}
                </span>
              ))}
            </span>
            <span className="names">
              {sight.chats.map((c) => (
                <span key={c.id} className={c.is}>
                  <Sign is={c.is} />
                  <span>{c.name}</span>
                </span>
              ))}
            </span>
          </span>
        </span>
      </button>
    );
  },
  (a, b) => a.at === b.at && a.slim === b.slim && a.picked === b.picked && a.onOpen === b.onOpen && JSON.stringify([a.sight, a.rect]) === JSON.stringify([b.sight, b.rect]),
);

/* ---------- all projects ---------- */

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
