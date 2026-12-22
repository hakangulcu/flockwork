// The lines between chats that write to each other, the words on the last of them, and what the signs mean.
import { memo, useMemo } from 'react';
import type { Id } from '../../shared/protocol';
import { Icon, type IconName } from '../components/icons';
import { Sign } from '../components/parts';
import { ago, type Shape } from '../model';
import type { Board, Pt } from './layout';
import { LANE, betweenOf, sceneOf } from './layout';
import { labels, round, type Label } from './lines';
import type { Link } from './scene';
import { linesIn, widthOf } from './words';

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

const WIDEST = 480;
const ROW = 18;

interface Size {
  w: number;
  h: number;
  ask: 1 | 2; // lines
  answer: boolean;
}

// How the words of a message can stand on its line, the best first: the question whole in one line or in two, with its answer
// or without; at last cut.
function sizesOf(by: string, ask: string, answer: string, time: string): Size[] {
  const rest = 26 + 20 + 12 + widthOf(time, 'text') + 4; // the edges, the sign and the time
  const said = `${by} ${ask}`;
  const one = widthOf(by, 'name') + 8 + widthOf(ask, 'text');
  let two = Math.max(120, one / 2);
  while (two < one && linesIn(said, 'name', two) > 2) two += 10;
  const below = answer ? 26 + 20 + widthOf(answer, 'text') + 4 : 0;
  const size = (w: number, rows: 1 | 2, back: boolean): Size => ({ w: Math.ceil(Math.min(WIDEST, w)), h: 4 + ROW * (rows + Number(back)), ask: rows, answer: back });
  const back = !!answer;
  const whole = [size(Math.max(one + rest, below), 1, back), size(Math.max(two + rest, Math.min(below, 320)), 2, back), size(one + rest, 1, false), size(two + rest, 2, false)].filter((s, i) => (i % 2 ? two : one) + rest <= WIDEST || (i % 2 && s.w === WIDEST));
  return [...whole, ...[320, 240, 160].map((w) => size(w, 1, back)), size(160, 1, false)];
}

// The words of a message stand on its line, where they cover no task, no card and no other words.
export function Chips({ all, board, now, onPick }: { all: readonly Drawn[]; board: Board; now: number; onPick(id: Id): void }) {
  const told = all.filter((l) => l.link.told);
  const sizes = told.map((l) => {
    const t = l.link.talks[0]!;
    return sizesOf(l.by, t.ask, t.answer, ago(t.message.at, now));
  });
  const key = JSON.stringify([sizes, told.map((l) => [l.pts, l.link.key])]);
  const places = useMemo(() => {
    const between = betweenOf(board).solids;
    const lanes = all.map((l) => l.pts);
    const areaOf = (l: Drawn) => (l.link.from === l.link.to ? board.areas.find((a) => a.key === l.link.from) : undefined);
    const on = told.map((l, i): Label<Size> => {
      const a = areaOf(l);
      return { pts: l.pts, sizes: sizes[i]!, solids: a ? [...sceneOf(a).solids, ...between.filter((r) => r !== a)] : between };
    });
    // Within a task there is seldom room between the cards: then they stand right below it.
    const first = labels(on, lanes);
    return labels(on.map((l, i) => {
      const a = first[i] ? undefined : areaOf(told[i]!);
      const y = a ? a.y + a.h + LANE / 2 : 0;
      return a ? { ...l, pts: [[a.x + 24, y], [a.x + a.w - 24, y]], solids: between } : l;
    }), lanes);
  }, [board, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return told.map((l, i) => {
    const at = places[i];
    const t = l.link.talks[0]!;
    return (
      at && (
        <button key={l.link.key} className="chip" style={{ left: at.x, top: at.y, width: at.w, height: at.h, '--c': l.color } as React.CSSProperties} title={`${l.link.talks.map((x) => x.text).join('\n')}\nClick to read it`} onClick={() => onPick(t.message.id)}>
          <Icon name={l.icon} />
          <span className={`ask n${at.ask}`}>
            <b>{l.by}</b> {t.ask}
          </span>
          <small>{ago(t.message.at, now)}</small>
          {at.answer && (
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

// What the signs mean that are on the map now: the six that say the most, in this order.
const WORDS: [Shape, string][] = [
  ['waiting', 'needs you'],
  ['crashed', 'failed or silent'],
  ['limit', 'at its limit'],
  ['working', 'works'],
  ['blocked', 'waits'],
  ['unread', 'done, not read yet'],
  ['done', 'done'],
  ['new', 'new'],
  ['starting', 'starts'],
  ['paused', 'stopped'],
  ['offline', 'not known'],
];
export const Legend = memo(
  ({ signs }: { signs: ReadonlySet<Shape> }) => (
    <div className="legend" aria-label="What the signs mean">
      {WORDS.filter(([is]) => signs.has(is))
        .slice(0, 6)
        .map(([is, word]) => (
          <span key={is}>
            <Sign is={is} />
            {word}
          </span>
        ))}
    </div>
  ),
  (a, b) => [...a.signs].sort().join() === [...b.signs].sort().join(),
);
