// What an area says when the map is seen from far: its name, how far it is, whose accounts work in it, and its chats with what
// they do. The text keeps its size on the screen, so the room for it changes with the zoom: what has none is left out whole
// and counted, never cut. Pure. Lines are 22 px, as in map.css.
import type { Id } from '../../shared/protocol';
import type { IconName } from '../components/icons';
import { accColor, shortName } from '../components/icons';
import { Model, isWorking, type Shape } from '../model';
import { wordsOf } from './card';
import { howFar, signOf, stateOf, wantOf, type AreaData } from './scene';
import { linesIn, widthOf } from './words';

export interface Sight {
  name: string;
  is: Shape;
  text: string;
  need: 'needs' | 'stuck' | null;
  accounts: { id: Id; icon: IconName; color: string; text: string }[];
  chats: { id: Id; name: string; is: Shape; does: string; time: string }[]; // those that need the user first, then those at work
}

export function sightOf(model: Model, a: AreaData, ready: string | undefined): Sight {
  const s = stateOf(model, a);
  const works = a.chats.filter((c) => !wantOf(model, c) && isWorking(c));
  const chats = [...s.wants, ...works, ...a.chats.filter((c) => !s.wants.includes(c) && !works.includes(c))];
  return {
    name: a.name,
    is: a.kind === 'offer' ? 'new' : s.is,
    text: a.kind === 'offer' ? 'Suggested' : s.wants.length > 1 ? `${s.wants.length} need you` : s.word || (a.task?.merged ? 'Merged' : (ready ?? howFar(model, a, s))),
    need: s.wants.length ? (s.is === 'waiting' ? 'needs' : 'stuck') : null,
    accounts: model.accounts.flatMap((x) => {
      const n = chats.filter((c) => c.accountId === x.id).length;
      return n ? [{ id: x.id, icon: x.look.icon, color: accColor(x), text: `${shortName(x, model.accounts)} ${n}` }] : [];
    }),
    chats: chats.map((c) => {
      const { text, time } = wordsOf(model, c, false);
      return { id: c.id, name: c.name, is: signOf(model, c), does: text, time };
    }),
  };
}

export interface Shows {
  title: 1 | 2; // lines
  as: 'lines' | 'names'; // of the chats: a line for each with what it does, or only names in a row
  does: ('beside' | 'below' | null)[]; // where it says what it does, for each that shows; null: there is no room for that
  more: number; // chats without a place
  airy: boolean; // a little room before the chats
}

const ROW = 22;
const PAD = { x: 12, y: 8 };
const SIGN = 20; // and the room after it
const AIR = 12;

// w, h: how large the area is on the screen.
export function showsIn(s: Sight, w: number, h: number): Shows {
  const wide = w - 2 * PAD.x;
  const rows = Math.floor((h - 2 * PAD.y) / ROW);
  const title = rows > 2 && linesIn(s.name, 'farTitle', wide) > 1 ? 2 : 1;
  const left = rows - title - 1 - flow(s.accounts.map((x) => 32 + widthOf(x.text, 'chip')), 4, wide);
  const shows = { title, more: 0 } as const;
  const n = s.chats.length;
  if (n && n <= left) {
    let spare = left - n;
    const does = s.chats.map((c) => {
      const beside = wide - SIGN - widthOf(c.name, 'far') - AIR - (c.time ? widthOf(c.time, 'far') + AIR : 0);
      const needs = widthOf(c.does, 'far') * 1.01;
      // What would be cut there has a line of its own, as long as there are some.
      if (needs > beside && spare > 0) return (spare--, 'below');
      return beside >= Math.min(60, needs) ? 'beside' : null;
    });
    return { ...shows, as: 'lines', does, airy: spare > 0 };
  }
  const widths = s.chats.map((c) => Math.min(wide, SIGN + widthOf(c.name, 'far')));
  let shown = n;
  while (shown && flow([...widths.slice(0, shown), ...(shown < n ? [widthOf(`${n - shown} more`, 'far')] : [])], AIR, wide) > left) shown--;
  return { ...shows, as: 'names', does: Array(shown).fill(null), more: left > 0 ? n - shown : 0, airy: false };
}

// In how many rows they stand, one after the other.
function flow(widths: readonly number[], gap: number, wide: number): number {
  let rows = widths.length ? 1 : 0;
  let used = 0;
  for (const w of widths) {
    if (used && used + gap + w * 1.01 > wide) (rows++, (used = 0));
    used += (used ? gap : 0) + w * 1.01;
  }
  return rows;
}
