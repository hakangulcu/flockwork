// The map seen from far, where the text of the cards would be too small to read: sight.ts says what an area shows.
import { memo, useImperativeHandle, useState, type Ref } from 'react';
import type { Id } from '../../shared/protocol';
import { Icon } from '../components/icons';
import { Sign } from '../components/parts';
import type { Model } from '../model';
import type { AreaBox, Rect } from './layout';
import type { AreaData } from './scene';
import { showsIn, sightOf, type Shows, type Sight } from './sight';

const place = (r: Rect): React.CSSProperties => ({ transform: `translate(${r.x}px,${r.y}px)`, width: r.w, height: r.h });

export interface FarZoom {
  to(scale: number): void;
}

// zoom: told of every step, it draws only when an area has room for something else.
export function FarAreas({ model, areas, boxes, ready, isPicked, zoom, from, onOpen }: { model: Model; areas: readonly AreaData[]; boxes: ReadonlyMap<string, AreaBox>; ready: ReadonlyMap<Id, string>; isPicked(at: string): boolean; zoom: Ref<FarZoom>; from: number; onOpen(at: string): void }) {
  const [scale, setScale] = useState(from);
  // In steps, and rather too small than too large: what was found to fit does.
  useImperativeHandle(zoom, () => ({ to: (s) => setScale(Math.min(from, 1.04 ** Math.floor(Math.log(s) / Math.log(1.04) + 1e-6))) }), [from]);
  return areas.map((a) => {
    const box = boxes.get(a.key);
    if (!box) return null;
    const sight = sightOf(model, a, ready.get(a.key));
    return <FarArea key={a.key} at={a.key} sight={sight} shows={showsIn(sight, box.w * scale, box.h * scale)} rect={{ x: box.x, y: box.y, w: box.w, h: box.h }} slim={box.slim} picked={isPicked(a.key)} onOpen={onOpen} />;
  });
}

// Drawn again only when one of its words or signs is another.
const FarArea = memo(
  function FarArea({ at, sight, shows, rect, slim, picked, onOpen }: { at: string; sight: Sight; shows: Shows; rect: Rect; slim: boolean; picked: boolean; onOpen(at: string): void }) {
    const { as, does, more } = shows;
    return (
      <button className={['far-area', slim && 'slim', sight.need, picked && 'picked'].filter(Boolean).join(' ')} style={place(rect)} data-at={at} tabIndex={-1} onClick={() => onOpen(at)}>
        <span className="same-size">
          <span>
            <strong className={`n${shows.title}`}>{sight.name}</strong>
            <span className="how">
              <Sign is={sight.is} />
              <span>{shows.text}</span>
            </span>
            {!slim && (
              <>
                <span className="who">
                  {sight.accounts.map((x) => (
                    <span key={x.id} style={{ '--c': x.color } as React.CSSProperties}>
                      <Icon name={x.icon} />
                      {x.text}
                    </span>
                  ))}
                </span>
                <span className={`chats ${as}${shows.airy ? ' airy' : ''}`}>
                  {sight.chats.slice(0, does.length).map((c, i) => (
                    <span key={c.id} className={c.is}>
                      <Sign is={c.is} />
                      <b>{c.name}</b>
                      {does[i]?.at === 'beside' && <span>{does[i].text}</span>}
                      {as === 'lines' && <time>{c.time}</time>}
                      {does[i]?.at.startsWith('below') && <span className={does[i].at}>{does[i].text}</span>}
                    </span>
                  ))}
                  {more > 0 && <span>{more} more</span>}
                </span>
              </>
            )}
          </span>
        </span>
      </button>
    );
  },
  (a, b) => a.at === b.at && a.slim === b.slim && a.picked === b.picked && a.onOpen === b.onOpen && JSON.stringify([a.sight, a.shows, a.rect]) === JSON.stringify([b.sight, b.shows, b.rect]),
);
