// The lines between chats that write to each other, the words on the last of them, and what the signs mean.
import { useMemo } from 'react';
import type { Id } from '../../shared/protocol';
import { Icon, type IconName } from '../components/icons';
import { Sign } from '../components/parts';
import { ago } from '../model';
import type { Board, Pt } from './layout';
import { betweenOf, sceneOf } from './layout';
import { labels, round, type Label } from './lines';
import type { Link } from './scene';
import { widthOf } from './words';

export interface Drawn {
  link: Link;
  pts: Pt[];
  color: string; // of the account of who asked
  icon: IconName;
  by: string; // who asked
  hot: boolean; // the user reads it now
}

export const Lines = ({ all, onPick }: { all: readonly Drawn[]; onPick(id: Id): void }) =>
  all.map(({ link, pts, color, hot }) => (
    <g key={link.key} className={['talks', link.told && 'told', hot && 'hot'].filter(Boolean).join(' ')} style={{ '--c': color } as React.CSSProperties} onClick={(e) => (e.stopPropagation(), onPick(link.talks[0]!.message.id))}>
      <title>{link.talks.map((t) => t.text).join('\n')}</title>
      <path className="hit" d={round(pts)} />
      <path data-p={link.from === link.to ? `${link.talks[0]!.from} ${link.talks[0]!.to}` : `${link.from} ${link.to}`} d={round(pts)} />
    </g>
  ));

const WIDEST = 360;
const LINE_H = 20;

// The words of a message stand on its line, where they cover no task, no card and no other words.
export function Chips({ all, board, now, onPick }: { all: readonly Drawn[]; board: Board; now: number; onPick(id: Id): void }) {
  const told = all.filter((l) => l.link.told);
  const words = told.map((l) => {
    const [t] = l.link.talks as [Link['talks'][number]];
    const time = ago(t.message.at, now);
    const wide = Math.max(20 + widthOf(l.by, 'name') + 8 + widthOf(t.ask, 'text') + 8 + widthOf(time, 'text'), 20 + widthOf(t.answer, 'text'));
    return { time, w: Math.min(WIDEST, Math.ceil(wide) + 28), h: 10 + LINE_H * (t.answer ? 2 : 1) };
  });
  const key = JSON.stringify(words.map((w, i) => [w.w, w.h, told[i]!.pts, told[i]!.link.key]));
  const places = useMemo(() => {
    const between = betweenOf(board).solids;
    const lanes = all.map((l) => l.pts);
    const on = told.map((l, i): Label => {
      const a = l.link.from === l.link.to && board.areas.find((x) => x.key === l.link.from);
      return { pts: l.pts, w: words[i]!.w, h: words[i]!.h, solids: a ? [...sceneOf(a).solids, ...board.areas.filter((x) => x !== a), ...between.slice(board.areas.length)] : between };
    });
    // Within a task there is seldom room between the cards: then they stand right below it.
    const first = labels(on, lanes);
    return first.map((r, i) => {
      const a = !r && told[i]!.link.from === told[i]!.link.to && board.areas.find((x) => x.key === told[i]!.link.from);
      if (!a) return r;
      const y = a.y + a.h + 28;
      return labels([...first.filter((x) => x).map((x) => ({ pts: [[x!.x + x!.w / 2, x!.y + x!.h / 2], [x!.x + x!.w / 2, x!.y + x!.h / 2]] as Pt[], w: x!.w, h: x!.h, solids: [] })), { ...on[i]!, pts: [[a.x + 24, y], [a.x + a.w - 24, y]], solids: between }], lanes).at(-1)!;
    });
  }, [board, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return told.map((l, i) => {
    const at = places[i];
    const [t] = l.link.talks as [Link['talks'][number]];
    return (
      at && (
        <button key={l.link.key} className="chip" style={{ left: at.x, top: at.y, width: at.w, height: at.h, '--c': l.color } as React.CSSProperties} title={`${l.link.talks.map((x) => x.text).join('\n')}\nClick to read it`} onClick={() => onPick(t.message.id)}>
          <span>
            <Icon name={l.icon} />
            <b>{l.by}</b>
            <span>{t.ask}</span>
            <small>{words[i]!.time}</small>
          </span>
          {t.answer && (
            <span className="back">
              <i />
              <span>{t.answer}</span>
            </span>
          )}
        </button>
      )
    );
  });
}

export const Legend = () => (
  <div className="legend" aria-label="What the signs mean">
    {([['working', 'works'], ['blocked', 'waits'], ['done', 'done'], ['waiting', 'needs you']] as const).map(([is, word]) => (
      <span key={is}>
        <Sign is={is} />
        {word}
      </span>
    ))}
  </div>
);
