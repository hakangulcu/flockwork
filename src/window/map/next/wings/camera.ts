// How one looks at the map: at all of it, as near as it fits, until the hand takes over: that goes as far out as it likes, and stays
// there. A small map is shown in a closer way before its words get small. The sentence at the top left stays free.
import { farKey, farY } from './beyond';
import { bend } from './calm';
import { TABS, chatsOf, isOn, isSmall, isThere, meet, onIsle, type OnTask } from './focus';
import { asIsle, emptyBox, groundsOf, isShown, isleOf, nameBox, nameGround, seatOf, type Isle } from './free';
import { bounds, layout } from './layout';
import { SIDE, isBare, isCut, isWhole, low, needingAt, rests, rightOf, sameWay, those, type Edge, type Pressed } from './edge';
import type { OnMap } from '../../../heard';
import { calm, clamp, level, mix, one, viewOf, type Agent, type Before, type Chat, type Fits, type Focus, type Gaps, type Look, type Model, type Msg } from './model';
import type { Id } from '../../../../shared/protocol';
import { BUNCH, HEAD, isPair } from '../hands/places';
import { half, winged } from './paths';
import { piecesOf } from './pieces';
import { asIfStill, countRows, newsOf, recountRows } from './rows';
import { grown, width, wrap } from './text';
import { DOWN, UP, atWorkIn, groundOf, trackAt } from './tracks';
import { askers, broke, brokenOnes, failedAt, failedOnes, opens, silentOnes } from './world';

const [LEAST, MOST] = [0.1, 2.6];
const WITH_ALL = 0.04; // Fit goes farther than he does by hand, when all of it has no room else
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const around = (all: readonly Box[]): Box => [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];

export const SMALL = 0.93; // down to here no letter grows, and 13 px are 12
const WHOLE = 11.95; // px of a word on the screen: when it would be smaller, all of the map cannot be read
const CUTS = [0.84, 0.8, 0.76, 0.72, 0.68]; // how small a map is drawn that is cut: letters and cards grow against it
const NAMED = 80; // of the map: a card down to below its name
export const [ROOF, FOOT, EDGE] = [22, 88, 24]; // px that stay free below the sentence, above the lower edge, at the sides
const BESIDE = 60; // and at the sides of a piece that he fits into the window

// What the map wants to show by itself: all of it if that can be read, else the part that he needs, with letters that he can read.
export function wanted(m: Model): Look {
  if (m.all) return allIn(m);
  const f = fitted(m);
  return isCut(m) ? part(m) : f;
}
const cutSize = (m: Model): number => (one(m, 'type-least') + 0.3) / grown(m, 14);

// All of a map that is too large to be read: as large as it has room in both directions, so with small cards that say less, in the middle of
// the free room. Who heard a sentence: all of those, as near as they fit.
function allIn(m: Model): Look {
  const top = m.top.bottom + ROOF;
  const [w, h] = [freeOf(m) - 2 * EDGE, m.VH - top - FOOT];
  const H = half(m);
  const lit = m.heard ? m.chats.filter((c) => m.heard!.chats.has(c.id)) : [];
  const b = bounds(m);
  const his = lit.some((c) => m.heard!.chats.get(c.id)!.way?.from === 'user') ? [[m.him.X - 30, m.him.Y - 30, m.him.X, m.him.Y + 30] as Box] : [];
  const box = lit.length ? around([...his, ...lit.map((c): Box => [c.X - H, c.Y - c.U, c.X + H, c.Y + c.D])]) : (m.seen = m.seen ? [...around([m.seen, b])] : b); // as fitted: it does not breathe with each agent
  const k = clamp(Math.min(w / (box[2] - box[0]), h / (box[3] - box[1]), cutSize(m)), WITH_ALL, MOST);
  const at = centred(m, k, box, freeOf(m));
  if (!m.heard) {
    // Where it has no room it begins below the sentence and at the left edge, and who is open stands in the view.
    const open = openBox(m);
    if ((b[2] - b[0]) * k > w + 1) at[1] = within(EDGE - b[0] * k, k, [b[0], b[2]], [EDGE, freeOf(m) - EDGE], open && [open[0], open[2]]);
    if ((b[3] - b[1]) * k > h + 1) at[2] = within(top - b[1] * k, k, [b[1], b[3]], [top, m.VH - FOOT], open && [open[1], open[3]]);
    at[2] = overTools(m, at[2], k, open);
  }
  m.all!.over = b[0] * k + at[1] < 0 || b[2] * k + at[1] > freeOf(m) || b[1] * k + at[2] < top - 1 || b[3] * k + at[2] > m.VH - FOOT + 1;
  return at;
}
// Where a map that is larger than its room lies in one direction: there, or as far beside it as it needs for what is open to be in the room;
// and nothing is bare at its ends.
type Ends = readonly [from: number, to: number];
const within = (at: number, z: number, [lo, hi]: Ends, [from, to]: Ends, open: Ends | null): number =>
  clamp(open ? Math.max(from - open[0] * z, Math.min(at, to - open[1] * z)) : at, to - hi * z, from - lo * z);
// What is open stands clear of a third row of words among the tools too. fitFoot only grows as long as the room is the same: when a word
// goes because the map moved for it, the map does not go back.
function overTools(m: Model, at: number, k: number, open: Box | null): number {
  m.fitFoot = Math.max(m.fitFoot, m.foot);
  return open ? at - clamp(open[3] * k + at - (m.VH - FOOT - m.fitFoot), 0, Math.max(0, open[1] * k + at - m.top.bottom - ROOF)) : at;
}
// What is open at the side, as it stands on the map: a card, with an agent that of its chat, the line of a job, or the two that talk.
function openBox(m: Model): Box | null {
  const t = trackAt(m, m.sel);
  if (t) return [...groundOf(m, t)];
  const talk = m.sel ? m.talks.get(m.sel) : undefined;
  const its = talk ? [talk.a, talk.b] : [openChat(m)].flatMap((c) => c ?? []);
  return its.length ? around(its.map((c): Box => [c.X - half(m), c.Y - c.h! / 2, c.X + half(m), c.Y + c.h! / 2])) : null;
}
function openChat(m: Model): Chat | null {
  const o = m.sel ? m.byId.get(m.sel) : undefined;
  return trackAt(m, m.sel)?.lead ?? (o?.is === 'agent' ? o.chat : o?.is === 'chat' ? o : null);
}
// That box in the middle of so much of the window.
function centred(m: Model, k: number, [x0, y0, x1, y1]: Box, room: number): Look {
  const top = m.top.bottom + ROOF;
  return [k, (room - (x0 + x1) * k) / 2, top + (m.VH - top - FOOT - (y0 + y1) * k) / 2];
}
function chatOf(m: Model, id: Id): Chat | undefined {
  const c = m.byId.get(id);
  return c?.is === 'chat' ? c : undefined;
}
// Who has to be in the window: who waits longest for him, else who failed last, else who has the newest word, else where most goes on.
// While he looks it is another one only when somebody else asks or failed, or when who wrote the newest word does not stand there
// whole: the map does not move with each word.
function focus(m: Model): Focus | null {
  const c = askers(m)[0] ?? m.chats.filter((q) => broke(m, q)).sort((a, b) => failedAt(b) - failedAt(a))[0];
  const last = [...m.newest.values()].reduce<Msg | null>((a, b) => (a && a.at >= b.at ? a : b), null);
  const was = m.focus?.ids.every((id) => chatOf(m, id)) ? m.focus : null;
  const talk: Focus['talk'] = last && [last.from.id, last.to.id];
  if (c) return was?.what === c.id ? was : { what: c.id, ids: [c.id], talk: last && last.from.parent === last.to.parent ? talk : null };
  if (was?.what === 'word' && (!talk || isWhole(m, chatOf(m, talk[0])!))) return was;
  if (talk) return was?.what === 'word' && was.ids.join() === talk.join() ? was : { what: 'word', ids: talk, talk: null };
  const o = chatOf(m, m.first ?? '') ?? m.roots[0];
  if (was?.what === 'most' && was.ids[0] === o?.id) return was;
  return o ? { what: 'most', ids: [o.id], talk: null } : null;
}
// Those at work or asking that stand in the window too: the nearest first, each one if there is still room for all. It is settled once
// for whom the map shows, and as room, not as names: it does not move when somebody begins to work or ends.
function alongOf(m: Model, there: readonly Chat[], card: (c: Chat) => Box, hasRoom: (b: Box) => boolean): Focus['along'] {
  const [first] = there;
  if (!first) return null;
  const far = (c: { X: number; Y: number }) => Math.hypot(c.X - first.X, c.Y - first.Y);
  const chats = m.chats.filter((c) => !there.includes(c) && (c.works || c.asks !== null)).map((c) => ({ X: c.X, Y: c.Y, box: card(c) }));
  const jobs = m.jobs.filter((t) => atWorkIn(m, t.lead) && t.now?.is === 'works').map((t) => ({ X: t.X, Y: t.Y, box: [...groundOf(m, t, t.X, t.Y)] as Box }));
  const come = [...chats, ...jobs].sort((a, b) => far(a) - far(b));
  let all = around(there.map(card));
  let any = false;
  for (const c of come) {
    const more = around([all, c.box]);
    if (hasRoom(more)) [all, any] = [more, true];
  }
  return any ? [all[0] - first.X, all[1] - first.Y, all[2] - first.X, all[3] - first.Y] : null;
}
// A map that is cut: in the middle of the window stands who has to be in it, with the one it works for and the newest talk if there is
// room for them. It moves from there only as far as those at work need who have room too. No empty ground beside the map, and nobody
// half below the sentence.
function part(m: Model): Look {
  const k = cutSize(m);
  const [x0, y0, x1, y1] = bounds(m);
  const [H, top] = [half(m), m.top.bottom + ROOF];
  const [w, h] = [m.VW - 2 * EDGE, m.VH - top - FOOT];
  m.focus = focus(m);
  const chats = (ids: readonly Id[]) => ids.map((id) => chatOf(m, id)).filter((c) => c !== undefined);
  const card = (c: Chat): Box => [c.x - H, c.y - c.h! / 2, c.x + H, c.y + c.h! / 2];
  const later = (c: Chat): Box => [c.X - H, c.Y - c.t!.h / 2, c.X + H, c.Y + c.t!.h / 2]; // where it glides to
  const hasRoom = (b: Box) => (b[2] - b[0]) * k < w && (b[3] - b[1]) * k < h;
  const its = chats(m.focus?.ids ?? []);
  const [first] = its; // who asks, or who wrote it
  let [l, u, r, d]: Box = first ? card(first) : [m.him.x, m.him.y, m.him.x, m.him.y];
  let there = its.slice(0, 1);
  if (first)
    for (const all of [its, [...its, ...(first.parent ? [first.parent] : [])]]) {
      const more = around(all.map(card));
      if (hasRoom(more)) [there, l, u, r, d] = [all, ...more];
      else if (all !== its && first.parent && first.parent.y > first.y) {
        // Who leads it stands lower, and as a whole it has no room: at least its name, else the line comes from nobody.
        const [x0, y0, x1] = card(first.parent);
        const named = around([[l, u, r, d], [x0, y0, x1, y0 + NAMED]]);
        if (hasRoom(named)) [there, l, u, r, d] = [all, ...named];
      }
    }
  // In the middle; what is larger than the window shows where it begins.
  const put = (lo: number, hi: number, a: number, b: number, from: number, long: number) => ((hi - lo) * k <= long ? from + (long - (lo + hi) * k) / 2 : clamp(Math.max(from + long / 2 - ((a + b) / 2) * k, from - a * k), from + long - hi * k, from - lo * k));
  let tx = put(x0, x1, l, r, EDGE, w);
  // Of the lower one of the talk at least the name.
  const talk = chats(m.focus?.talk ?? []).sort((a, b) => a.y - b.y);
  if (talk.length > 1) {
    const [up, low] = talk as [Chat, Chat];
    const [t, b] = [Math.min(u, up.y - up.h! / 2), Math.max(d, low.y - low.h! / 2 + 68)];
    if ((b - t) * k <= h && talk.every((c) => (c.x - H) * k + tx >= 0 && (c.x + H) * k + tx <= m.VW)) {
      [l, r] = [Math.min(l, up.x - H, low.x - H), Math.max(r, up.x + H, low.x + H)];
      [u, d, there] = [t, b, [...there, up, low]];
    }
  }
  let ty = put(y0, y1, u, d, top, h);
  if (m.focus && m.focus.along === undefined) m.focus.along = alongOf(m, there, later, hasRoom);
  const along = first && m.focus?.along;
  if (along && hasRoom([l, u, r, d])) {
    // Only as far as they need it. Those it opened on stay whole, and there is no empty ground also when one of the others went.
    const into = (v: number, a: number, b: number, from: number, long: number) => clamp(v, from - a * k, from + long - b * k);
    const on = (v: number, lo: number, hi: number, from: number, long: number) => clamp(v, from + long - hi * k, from - lo * k);
    if ((x1 - x0) * k > w) tx = on(into(into(tx, first.x + along[0], first.x + along[2], EDGE, w), l, r, EDGE, w), x0, x1, EDGE, w);
    if ((y1 - y0) * k > h) ty = on(into(into(ty, first.y + along[1], first.y + along[3], top, h), u, d, top, h), y0, y1, top, h);
    d = Math.max(d, first.y + along[3]);
  }
  let under = 0;
  for (const c of m.chats) {
    if (c.vis < 0.5) continue;
    const said = c.his && c.order ? wrap(m, c.order.text, 14, 400, mix(m, 228, 290), level(m, 'order')).length * 20 * m.Z + 30 : 0;
    const high = Math.min(c.y - c.h! / 2, c.y - said);
    if (high * k + ty < top && (c.y + c.h! / 2) * k + ty > top - 6) under = Math.max(under, top - high * k - ty);
  }
  if (under && d * k + ty + under < m.VH - FOOT) ty += under;
  return [k, tx, ty];
}

// How much of the window stays empty beside a map that is cut, at the left, the right, the top and the foot; under 0: it goes on there.
export function gaps(m: Model): Gaps {
  const [x0, y0, x1, y1] = bounds(m);
  return [x0 * m.k + m.tx - EDGE, m.VW - EDGE - x1 * m.k - m.tx, y0 * m.k + m.ty - m.top.bottom - ROOF, m.VH - FOOT - y1 * m.k - m.ty];
}
// After he answered it stands, but it does not show empty ground at one side while it goes on at the other one. most: what was empty then.
function withoutGaps(m: Model, most: Gaps): Look | null {
  const now = gaps(m);
  const by = (a: number, b: number) => {
    const [lo, hi] = [now[a]!, now[b]!];
    if (hi < 0 && lo > 0) return -Math.min(-hi, Math.max(0, lo - Math.max(0, most[a]!)));
    return lo < 0 && hi > 0 ? Math.min(-lo, Math.max(0, hi - Math.max(0, most[b]!))) : 0;
  };
  const [x, y] = [by(0, 1), by(2, 3)];
  return Math.abs(x) + Math.abs(y) < 0.5 ? null : [m.k, m.tx + x, m.ty + y];
}

// spare: px below it that have to be free too.
const freeOf = (m: Model): number => m.VW - (m.heard ? m.room : m.fits ? m.side : 0);
export function fitted(m: Model, spare = 0): Look {
  const b = bounds(m);
  b[3] += spare;
  const s = m.seen;
  const [x0, y0, x1, y1] = (m.seen = s ? [Math.min(s[0], b[0]), Math.min(s[1], b[1]), Math.max(s[2], b[2]), Math.max(s[3], b[3])] : b);
  const pad = mix(m, 22, 44);
  const w = freeOf(m) - 2 * pad;
  const below = (top: number): Look => {
    const h = m.VH - top - 60;
    const k = clamp(Math.min(w / (x1 - x0), h / (y1 - y0)), LEAST, 1.12);
    return [k, pad + (w - (x0 + x1) * k) / 2, top + (h - (y0 + y1) * k) / 2];
  };
  const a = below(m.isles ? TABS + 12 : 26);
  const free = (f: Look) => freeOf(m) - pad - (x1 * f[0] + f[1]);
  const even = (f: Look): Look => {
    if (m.level) f[1] += Math.min(16, Math.max(0, free(f)) * 0.35);
    return f;
  };
  // The map steps aside for the words, and where there is no room for that it begins below them.
  let need = m.step.right;
  const see = (x: number, y: number) => {
    if (y * a[0] + a[2] < m.top.bottom + 18) need = Math.max(need, m.top.right + 64 - (x * a[0] + a[1]));
  };
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    // His line to it, with his words on it.
    if (c.his) {
      const said = c.order ? wrap(m, c.order.text, 14, 400, mix(m, 228, 290), level(m, 'order')).length * 20 * m.Z + 34 : 0;
      asIsle(m, c, () => see(m.him.x + (Math.abs(m.him.y - c.y) < 1 ? 0 : 60), c.y - said - 8));
    }
    if (!winged(m, c, 'L')) {
      see(c.x - half(m), c.y - c.U);
      continue;
    }
    if (calm(m, c)) {
      for (const p of c.parts) if (p.side === 'L' && p.half === 'up' && !p.goesOn && p.n && c.titles! > 0.5) see(c.x - (c.bow.L - bend(m, c, p.head) + 16 + 220), c.y - p.head - 52 * m.Z);
      for (const a of c.agents) if (a.sg < 0 && (a.na ?? 0) > 0.5) see(c.x - c.bow.L - 300, c.y + a.ny! - a.note!.h / 2);
      continue;
    }
    const named = c.up.L.filter((q) => q.app > 0.5 && (q.w ?? 0) > 0.5);
    for (const q of named) see(q.x - 14 - Math.min(q.nw || 320, width(m, q.name, 14)), q.y - 14);
    const top = named.at(-1);
    if (top && c.groups.length) see(top.x - 14 - (c.headW || 320), top.y - (top.hp ?? 0) / 2 - 32);
  }
  if (m.isles) for (const b of nameGround(m)) see(b[0], b[1]);
  for (const t of m.jobs) if (t.vis >= 0.3) see(t.x - half(m), t.y - UP * m.Z);
  if (m.step.below || need > free(a)) {
    m.step.below = true;
    return even(below(Math.max(92, m.top.bottom + 12))); // it can have more lines
  }
  if (need > 0) {
    m.step.right = need;
    a[1] += need;
    return a;
  }
  return even(a);
}

const steps = (v: number) => clamp(Math.round(v * 25) / 25, 0.6, 1);
function setLevel(m: Model, l: number): void {
  m.level = l;
  anew(m);
}
function setScale(m: Model, v: number): void {
  if (v === m.KF) return;
  const was = m.Z;
  m.KF = v;
  m.Z = grown(m, 14) / 14;
  for (const c of m.chats) for (const q of ['askH', 'askF', 'askMore'] as const) c[q] *= m.Z / was; // the buttons grow with their card
}
// The name of a group is the hand it is moved by: 26 px high, and 5 px from the card, however small the map is.
const headFor = (m: Model, k: number) => (m.bunches.length ? Math.max(HEAD, 31 / k) : HEAD);
export const anew = (m: Model) => {
  m.seen = null;
  m.step = { right: 0, below: false };
};

// Height is what is missing, and not width.
const isTall = (m: Model): boolean => {
  const [x0, y0, x1, y1] = m.seen ?? bounds(m);
  return (m.VH - 86) / (y1 - y0) < (freeOf(m) - 2 * mix(m, 22, 44)) / (x1 - x0);
};
// How large it is when all of it is in the window.
const measured = (m: Model, lay: () => void): number => {
  lay();
  anew(m);
  const k = fitted(m)[0];
  anew(m);
  return k;
};
const isRead = (m: Model, k: number): boolean => k * grown(m, one(m, 'type-words')) >= WHOLE;
// Draws it smaller, with letters and cards that grow against it, until all of it is in the window.
function shrink(m: Model, k: number, lay: () => void): number {
  for (let i = 0, q = steps(k); i < 4 && q < 0.93 && q !== m.KF; i++) {
    setScale(m, q);
    k = measured(m, lay);
    q = Math.min(q, steps(k));
  }
  return k;
}
// All of it cannot be read: first its whole width has to fit, else its whole height, and else it is cut on both sides.
function cutIt(m: Model, lay: () => void): void {
  m.cut = true;
  const fits = (sizes: readonly number[], ok: (wide: boolean, high: boolean) => boolean): boolean => {
    for (const q of sizes) {
      setScale(m, q);
      m.head = headFor(m, cutSize(m));
      lay();
      const [x0, y0, x1, y1] = bounds(m);
      const high = (y1 - y0) * cutSize(m) <= m.VH - m.top.bottom - ROOF - FOOT;
      if (!ok((x1 - x0) * cutSize(m) <= freeOf(m) - 2 * EDGE, high)) continue;
      if (!high && !m.tight) {
        m.tight = true;
        lay();
      }
      return true;
    }
    return false;
  };
  void (fits(CUTS, (wide) => wide) || fits(CUTS.slice(0, 3), (_, high) => high) || fits(CUTS.slice(0, 1), () => true));
  anew(m);
}

// From afar a name keeps its size, so it takes more of the ground the farther all of it is: both are found together.
function namesAsFar(m: Model, lay: () => void): void {
  const f = m.isles!;
  for (let i = 0; i < 8; i++) {
    const k = Math.min(1, wanted(m)[0]);
    if (Math.abs(k - f.scale) < 0.002) return;
    [f.scale, f.news] = [k, true];
    lay();
    anew(m);
  }
}
const TABS_TAKE = 20; // px that the sentence goes down for the row of tabs (values.css: .wings-top)
// The first task came, or the last one went, while he looks: all stand elsewhere, so all are measured and fitted as when the map opens.
// Where he chose a view himself that stays.
export function allElsewhere(m: Model): void {
  m.top = { ...m.top, bottom: m.top.bottom + (m.isles ? TABS_TAKE : -TABS_TAKE) }; // the row of tabs comes, or goes, with this
  if (m.auto || m.fits || m.chosen) return refit(m, true);
  const look: Look = [m.k, m.tx, m.ty];
  m.auto = true;
  settle(m, true);
  [m.auto, m.aim, m.still] = [false, null, 0];
  [m.k, m.tx, m.ty] = look;
}
// Fits all at once, in the roomiest way that can be read. soft: the look glides there.
export function settle(m: Model, soft = false): void {
  if (!m.auto) return;
  const { all, rows } = m;
  m.all = null;
  for (const c of m.chats) c.kept = 0;
  if (!soft) (m.before ?? m).lettering = null;
  const [was, alive]: [Look, boolean] = [[m.k, m.tx, m.ty], m.alive];
  m.alive = false;
  m.rows = -1; // its size is chosen without the list and the counts
  [m.cut, m.tight, m.focus] = [false, false, null];
  // While it opens, who stands above what he placed is found anew each time: from the places of the app, as large as they are now.
  // Else each try begins with what the map remembered before the first one.
  const from = opens(m) ? null : m.laid;
  const layAll = () => {
    m.laid = from;
    if (m.isles?.fresh && !m.isles.drawn && !opens(m)) {
      m.isles.packed = null; // for the cards as they are drawn in this way
      for (const c of m.chats) c.kept = 0;
    }
    layout(m);
  };
  if (m.isles?.drawn && !opens(m)) {
    // Nobody changes his place because the window does: only the look goes there.
    m.rows = Math.max(0, rows);
    layAll();
    anew(m);
    namesAsFar(m, layAll);
    [m.aim, m.still, m.swift, m.alive] = [null, soft ? 0 : 9, soft ? 0.9 : 0, soft && alive];
    [m.k, m.tx, m.ty] = soft ? was : wanted(m);
    return;
  }
  setScale(m, 1);
  m.head = HEAD;
  const drawn = m.isles && !m.isles.fresh ? m.isles.drawn : null; // as it was when all got their places
  if (drawn) {
    setScale(m, drawn.KF);
    setLevel(m, drawn.level);
    layAll();
    anew(m);
  } else for (let l = 0; l < 3; l++) {
    setLevel(m, l);
    layAll();
    anew(m);
    let k = fitted(m)[0];
    if (k < 0.9 && isTall(m)) m.tight = true;
    if (k < 0.9 && l < 2) continue;
    anew(m);
    k = shrink(m, k, layAll);
    if (m.isles && !isRead(m, k)) {
      setScale(m, 1);
      setLevel(m, 1);
      layAll();
      anew(m);
      break;
    }
    if (!isRead(m, k)) {
      cutIt(m, layAll);
      break;
    }
    for (let i = 0; i < 6 && headFor(m, fitted(m)[0]) > m.head + 1; i++) {
      m.head = headFor(m, fitted(m)[0]) * 1.02;
      layAll();
      anew(m);
    }
    break;
  }
  countRows(m, from);
  if (m.isles) m.isles.drawn = { level: m.level, KF: m.KF };
  if (m.isles && !(m.isles.fresh && opens(m))) namesAsFar(m, layAll);
  // In another window he goes on looking at all of it; so are all who heard a sentence shown, also on a map that is lit as it opens.
  if (m.cut && (all || m.heard)) m.all = all ?? { over: false, lettering: null };
  m.aim = null;
  m.still = soft ? 0 : 9;
  [m.k, m.tx, m.ty] = soft ? was : wanted(m);
  m.swift = soft ? 0.9 : 0;
  m.alive = soft && alive;
}
// How it would be shown if it opened now, with everybody where he stands. While somebody looks at it nobody lays it out anew.
type Way = Pick<Model, 'cut' | 'tight' | 'level' | 'KF' | 'head' | 'rows'>;
const asOpened = (m: Model): Way =>
  asIfStill(m, () => {
    m.auto = true;
    settle(m);
    const { cut, tight, level, KF, head, rows } = m;
    return { cut, tight, level, KF, head, rows };
  });
const canRead = (m: Model): boolean => !asOpened(m).cut;
// The window has another size. A view that the app chose goes back to rest, but what he pressed stays while the map is still too large
// for the window; one that he moved stays as it is.
export function resized(m: Model): void {
  if (m.fits && !m.heard) return refit(m, false);
  if (m.all) allIn(m);
  if (m.chosen && !(m.all ? m.all.over : m.cut && !canRead(m))) [m.auto, m.back] = [true, null];
  settle(m);
}
const [GLIDES, WAITS] = [1.2, 0.6]; // s
// While the day goes on it goes over to that way in one step, and the look glides there.
function goOver(m: Model, { KF, rows, ...way }: Way): void {
  for (const c of m.chats) c.kept = 0;
  setScale(m, KF);
  Object.assign(m, way);
  if (m.cut && m.fits) m.all ??= { over: false, lettering: null };
  m.rows = Math.min(m.rows, rows);
  anew(m);
  [m.auto, m.moving, m.recount, m.low] = [true, true, true, 0];
  m.loose = GLIDES; // the cards glide to their new size: how large they were does not count
}
// A map that is cut can be read as a whole again after somebody went, or a card got smaller. To find that out it is laid out several
// times: once for all changes within WAITS, and never in between.
function wayBack(m: Model): Way | null {
  if (m.isles) return null;
  const news = `${newsOf(m)}|${m.beyond.length}`;
  if (m.tried.news !== news) m.tried = { news, wait: m.tried.wait || WAITS };
  if (!m.tried.wait) return null;
  m.moving = true;
  m.tried.wait = Math.max(0, m.tried.wait - m.dt);
  if (m.tried.wait) return null;
  const way = asOpened(m);
  return way.cut ? null : way;
}
// The buttons of a question are measured once they stand in the window, so many px of the map. While the map opens it opens again with
// them: near the limit of what can be read there is one answer, whatever came first. fresh: nothing of it was drawn yet. Says true
// when it did.
export function hasButtons(m: Model, c: Chat, high: number, more = 0, fresh = false): boolean {
  const q = c.folded ? 'askF' : 'askH';
  if (Math.abs(high - c[q]) <= 1 && Math.abs(more - c.askMore) <= 1) return false;
  if (!c[q] && m.focus?.what === c.id) m.focus.along = undefined; // it needs more room than when that was settled
  [c[q], c.askMore] = [high, more];
  const again = m.auto && (fresh || opens(m));
  if (again) settle(m);
  m.moving = m.recount = true;
  return again;
}

// One step. Says true while it moves.
export function look(m: Model): boolean {
  if (m.on && !m.heard) stayOn(m);
  m.swift = Math.max(0, m.swift - m.dt);
  if (m.fits && !m.heard && !m.held && !m.returns && m.fitFor !== fitFor(m)) refit(m, true);
  if (m.returns) {
    m.moving = true;
    if ((m.returns.in -= m.dt) <= 0) [m.returns] = [null, Object.assign(m, m.returns.to)];
  }
  if (!m.held && (m.rowsOf !== m.unfolded || (m.recount && m.auto))) recountRows(m);
  if (m.loose > 0) {
    // A row went, or all is shown in another way: what was in sight before does not hold the map.
    m.loose -= m.dt;
    m.moving = true;
    if (m.auto) anew(m);
  }
  if (m.shows && m.fits && !m.heard && openBox(m)) m.shows = null; // it stands in the view as that is fitted
  if (m.shows) follow(m);
  if (m.auto) m.chosen = false;
  if (m.auto) m.answered = null;
  const answered = m.answered && !m.back && !m.held ? m.answered : null;
  if (!m.all && m.cut && (m.auto || answered)) {
    const way = wayBack(m);
    if (way) goOver(m, way);
  }
  let to = m.auto ? wanted(m) : (m.aim ?? (answered && withoutGaps(m, answered)));
  if (m.side && !m.held && !m.fits && fill(m, to ?? [m.k, m.tx, m.ty])) to = m.aim;
  if (m.auto && to && !m.all) {
    const [k] = to;
    const other = !m.isles && !m.cut && m.loose <= 0 && (!isRead(m, k) || (k < 0.86 && (m.level < 2 || steps(k) < m.KF || headFor(m, k) > m.head * 1.05)));
    m.low = other ? m.low + m.dt : 0;
    if (m.low > WAITS) goOver(m, asOpened(m));
  }
  if (!to) {
    m.still++;
    return false;
  }
  const d = Math.abs(to[0] - m.k) * 900 + Math.abs(to[1] - m.tx) + Math.abs(to[2] - m.ty);
  if (d < 0.4 || !m.alive) {
    // Once it stands it stays: what grows on it does not move the map under him.
    if (m.isles && m.auto && !opens(m) && m.alive) [m.auto, m.chosen] = [false, true];
    [m.k, m.tx, m.ty] = to;
    if (!m.auto) m.aim = null;
    m.still++;
    return m.low > 0;
  }
  const e = 1 - Math.exp(-m.dt * ((m.auto || !m.aim) && !m.swift ? 2.6 : 7));
  // The point that stands in both looks at the same place stays there on the way too: from far it is a straight way, and no swing.
  const all = to[0] / m.k;
  const by = all ** e;
  const part = Math.abs(all - 1) < 1e-6 ? e : (1 - by) / (1 - all);
  m.k *= by;
  m.tx = m.tx * by + (to[1] - m.tx * all) * part;
  m.ty = m.ty * by + (to[2] - m.ty * all) * part;
  m.still = 0;
  return true;
}

export function byHand(m: Model): void {
  if (m.held) m.held.rest = false;
  m.shows = null;
  m.auto = m.chosen = m.fills = false;
  m.fits = false;
  m.aim = m.back = m.answered = m.returns = m.all = null;
  m.still = 0;
}
// It is moved for him, not by him: it ends at the edge as it did before.
export function forHim(m: Model): void {
  const { auto, chosen } = m;
  byHand(m);
  m.chosen = auto || chosen;
}
export function pan(m: Model, dx: number, dy: number): void {
  byHand(m);
  m.tx += dx;
  m.ty += dy;
}
// Where the zoom ends: -1 it goes no farther out, 1 no nearer.
export function endOf(m: Model): -1 | 0 | 1 {
  const k = m.auto ? m.k : (m.aim?.[0] ?? m.k);
  return k <= LEAST ? -1 : k >= MOST ? 1 : 0;
}
// How much nearer one event of a pinch or of a wheel goes, dy in px. A pinch sends a few at a time, a notch of a mouse wheel 100 at once:
// one event counts at most NOTCH, so that he never jumps past what he looks at.
const [WHEEL, NOTCH] = [0.01, 18];
export const byWheel = (dy: number): number => Math.exp(-clamp(dy, -NOTCH, NOTCH) * WHEEL);
// What is under the pointer stays there, and all grows alike in both directions.
export function zoomAt(m: Model, x: number, y: number, by: number): void {
  const n = clamp(m.k * by, Math.min(LEAST, m.k), MOST);
  m.tx = x - ((x - m.tx) * n) / m.k;
  m.ty = y - ((y - m.ty) * n) / m.k;
  m.k = n;
  byHand(m);
}
// "−", "+" and the keys have no pointer: the middle of the free window stays. A map that has room there as a whole stands in the middle, and
// where nobody would be in sight the chat nearest to the middle comes.
export function zoomTo(m: Model, by: number): void {
  const [k, tx, ty] = m.aim ?? [m.k, m.tx, m.ty];
  const n = clamp(k * by, Math.min(LEAST, k), MOST);
  const [x, y] = [rightOf(m) / 2, m.VH / 2];
  byHand(m);
  const b = bounds(m);
  const mid = centred(m, n, b, 2 * x);
  const [isWide, isHigh] = [(b[2] - b[0]) * n > 2 * x - 2 * EDGE, (b[3] - b[1]) * n > m.VH - m.top.bottom - ROOF - FOOT];
  m.aim = [n, isWide ? x - ((x - tx) * n) / k : mid[1], isHigh ? y - ((y - ty) * n) / k : mid[2]];
  if (!isBare(m, m.aim)) return;
  const far = (c: Chat) => Math.hypot(c.x * k + tx - x, c.y * k + ty - y);
  const c = m.chats.filter((q) => isOn(m, q)).reduce((a, q) => (far(q) < far(a) ? q : a));
  m.aim = [n, x - c.x * n, y - c.y * n];
}
export function goTo(m: Model, x: number, y: number): void {
  const k = Math.min(MOST, Math.max(1.15, m.k * 1.3));
  byHand(m);
  m.aim = [k, m.VW / 2 - x * k, m.VH / 2 - y * k];
}
// All of it: as it is when it can be read, else small, and from there back to what he saw.
export function fit(m: Model): void {
  if (m.heard) return anewOf(m);
  if (!m.on && m.all && (m.auto || !canRead(m))) {
    m.fits = false;
    return turn(m, null);
  }
  fitTo(m, 'all');
}
// One of the ways in the menu of the percent. Only all of it stays on (m.fits): the others show him a part, and then he leads, as after a
// zoom by hand.
export function fitTo(m: Model, way: Fits): void {
  if (m.heard) return anewOf(m);
  if (way === 'all' && fromTask(m)) return;
  m.on = null;
  const open = way === 'open' ? openGround(m) : null;
  if (way === 'open' && !open) return;
  byHand(m);
  if (way === 'all') return refit(m, true);
  [m.aim, m.moving, m.swift] = [open ? fitBox(m, open) : fitWide(m), true, 0.9];
}
const fitFor = (m: Model): string => `${m.VW} ${m.VH} ${m.side}`;
function refit(m: Model, soft: boolean): void {
  [m.fitFor, m.fitFoot] = [fitFor(m), 0];
  m.back = m.shows = null;
  [m.fits, m.auto, m.all] = [true, true, m.all ?? { over: false, lettering: null }];
  settle(m, soft);
}
// The piece of work of what is open: that chat with those it leads, or who leads it.
function openGround(m: Model): Box | null {
  const c = openChat(m);
  const o = c && piecesOf(m).find((q) => q.chats.includes(c));
  return o ? [o.x0, o.y0, o.x1, o.y1] : null;
}
function fitBox(m: Model, box: Box): Look {
  const [w, h] = [rightOf(m) - 2 * BESIDE, m.VH - m.top.bottom - ROOF - FOOT];
  return centred(m, clamp(Math.min(w / (box[2] - box[0]), h / (box[3] - box[1])), LEAST, 1.12), box, rightOf(m));
}
// All columns beside each other, as near as they have room, but no nearer than they are drawn. What he looked at stays in the middle of the height.
function fitWide(m: Model): Look {
  const [x0, y0, x1, y1] = bounds(m);
  const [left, right, top, end] = [EDGE, rightOf(m) - EDGE, m.top.bottom + ROOF, m.VH - FOOT];
  const k = clamp((right - left) / (x1 - x0), WITH_ALL, 1);
  const open = openBox(m);
  const [, tx, ty] = centred(m, k, [x0, y0, x1, y1], rightOf(m));
  const mid = (top + end) / 2;
  return [
    k,
    (x1 - x0) * k > right - left + 1 ? within(left - x0 * k, k, [x0, x1], [left, right], open && [open[0], open[2]]) : tx,
    (y1 - y0) * k > end - top + 1 ? within(mid - ((mid - m.ty) / m.k) * k, k, [y0, y1], [top, end], open && [open[1], open[3]]) : ty,
  ];
}
// Frames that come so far apart are not looked at as a movement, as behind another window: then all stands at its end at once, and no
// word stays half gone. ms: since the last one; null: the map rested.
const SLOW = 250;
export function tick(m: Model, ms: number | null): void {
  m.dt = ms === null ? 1 / 60 : Math.min(0.05, ms / 1000);
  if (ms !== null && ms > SLOW) m.alive = false;
}
function turn(m: Model, all: Model['all']): void {
  [m.back, m.shows, m.aim, m.low, m.still, m.moving, m.swift] = [null, null, null, 0, 0, true, 0.9];
  [m.all, m.auto] = [all, true];
}
function allOf(m: Model): void {
  if (!m.auto || !m.cut) {
    [m.all, m.auto, m.back, m.shows] = [null, true, null, null];
    settle(m, true);
  }
  if (m.cut) turn(m, { over: false, lettering: null });
}

// Who heard a sentence (m.heard): all of the map beside the answer, as it opens and with Fit.
function anewOf(m: Model): void {
  m.auto = false;
  allOf(m);
}
const LOOKS = ['fits', 'fitFor', 'fitFoot', 'auto', 'chosen', 'all', 'back', 'k', 'tx', 'ty', 'cut', 'tight', 'level', 'KF', 'head', 'rows', 'seen', 'step', 'focus', 'fills', 'laid', 'rooms', 'stood'] as const satisfies readonly (keyof Before)[];
// The answer came: so he looked at the map before it.
export function light(m: Model, heard: OnMap): void {
  const [k, tx, ty] = (m.returns && m.aim) ?? [m.k, m.tx, m.ty]; // on his way back from the last one
  m.before ??= { ...(Object.fromEntries(LOOKS.map((x) => [x, m[x]])) as unknown as Before), ...m.returns?.to, k, tx, ty, step: { ...(m.returns?.to ?? m).step }, kept: new Map(m.chats.map((c) => [c.id, c.kept])), unseen: !viewOf(m).lettering, lettering: null };
  m.returns = null;
  m.heard = heard;
  anewOf(m);
}
// It went: the map is where it was, and as large, in the same view.
export function unlight(m: Model): void {
  const was = m.before;
  [m.heard, m.points, m.before] = [null, null, null];
  if (!was) return;
  const { k, tx, ty, KF, auto, seen, step, kept, unseen, lettering: _, ...look } = was;
  const { laid, rooms, stood } = look;
  if (unseen) {
    // It was lit from its first picture on: now it opens, with the chat that stands at the side in sight.
    Object.assign(m, look, { auto: true, seen, step });
    [m.all, m.answered, m.low] = [null, null, 0];
    return settle(m, true);
  }
  for (const c of m.chats) c.kept = kept.get(c.id) ?? 0;
  setScale(m, KF);
  Object.assign(m, look, { auto: false, aim: [k, tx, ty] });
  [m.shows, m.answered, m.low] = [null, null, 0];
  [m.still, m.swift, m.moving] = [0, 0.9, true];
  // How far the map reaches, and who had to make room, is measured again when all stand in their places.
  m.returns = { in: RETURNS, to: { auto, seen, step, laid, rooms, stood } };
}
const RETURNS = 1.6; // seconds

// The map only moves for the side when what was pressed would lie under it. It may move itself while it unfolds, or be off its
// way in a window of another size: so look() asks until it stands. covered: px at the right.
export function show(m: Model, id: string, covered: number): void {
  if (!isAway(m, id)) m.shows = { id, covered };
}
// Of a list of agents: the chat of the one that stands first in it (ListSide.tsx).
function firstIn(m: Model, id: string): Chat | undefined {
  if (id === 'silent') return silentOnes(m)[0]?.chat;
  return brokenOnes(m)[0] ?? failedOnes(m).sort((a, b) => (b.end ?? 0) - (a.end ?? 0))[0]?.chat;
}
// An agent, with the card of its chat: while that lies outside neither of them is drawn. ITS_NAME: px of the screen beside its dot. With no
// room for both beside each other only the card comes; above each other as much of the way to the agent as has room.
const ITS_NAME = 180;
function withItsChat(m: Model, a: Agent, covered: number): void {
  const c = a.chat;
  const [H, h] = [half(m), withButtons(c) / 2];
  const [x, y] = [a.x - c.x + c.X, a.y - c.y + c.Y];
  const k = m.auto ? wanted(m)[0] : (m.aim?.[0] ?? m.k);
  const [x0, x1] = [Math.min(c.X - H, x - ITS_NAME / k), Math.max(c.X + H, x + ITS_NAME / k)];
  if ((x1 - x0) * k > m.VW - covered - 2 * EDGE) return void reveal(m, c.X, c.Y, H, covered, h);
  const long = Math.max(2 * h, (low(m) - 92 - m.top.bottom - ROOF) / k);
  const [y0, y1] = [Math.max(Math.min(c.Y - h, y - 24), c.Y + h - long), Math.min(Math.max(c.Y + h, y + 24), c.Y - h + long)];
  reveal(m, (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, covered, (y1 - y0) / 2);
}
// How high a card is where it comes to stand: there its buttons have room.
const withButtons = (c: Chat): number => (c.mute ? c.tall : (c.h ?? 0));
// Where the map moves for a card it takes the name of its task along, when both have room.
function withItsName(m: Model, c: Chat, covered: number): void {
  const t = isleOf(m, c);
  if (!t) return;
  const [k, h] = [m.aim![0], withButtons(c) / 2];
  const [x0, y0, x1, y1] = around([[c.X - half(m), c.Y - h, c.X + half(m), c.Y + h], nameBox(m, t, { x: t.him.X, y: t.him.Y }, Math.min(1, k))]);
  if ((x1 - x0) * k > m.VW - covered - 2 * EDGE || (y1 - y0) * k > low(m) - 92 - m.top.bottom - ROOF) return;
  reveal(m, (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, covered, (y1 - y0) / 2);
}
function follow(m: Model): void {
  const { id, covered } = m.shows!;
  if (!m.moving) m.shows = null;
  const o = id === 'silent' || id === 'failed' ? firstIn(m, id) : m.byId.get(id.replace(/^done:/, ''));
  const t = m.talks.get(id);
  const job = trackAt(m, id);
  if (o?.is === 'agent' && !o.listed) withItsChat(m, o, covered);
  else if (o) {
    const c = o.is === 'agent' ? o.chat : o; // it stands in the list under the card
    if (reveal(m, c.X, c.Y, half(m), covered, withButtons(c) / 2)) withItsName(m, c, covered);
  }
  else if (job) reveal(m, job.X, job.Y + ((DOWN - UP) / 2) * m.Z, half(m), covered, ((UP + DOWN) / 2) * m.Z);
  else if (t) reveal(m, Math.max(t.a.X, t.b.X), (t.a.Y + t.b.Y) / 2, half(m), covered);
  const two = m.bunches.find((g) => isPair(g.id) && (id === BUNCH + g.id || g.chats.some((c) => c.id === id))); // both stay in sight
  if (two) {
    const [ys, xs] = [two.chats.map((c) => c.Y), two.chats.map((c) => c.X)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    reveal(m, Math.max(...xs), (y0 + y1) / 2 - 10, half(m), covered, (y1 - y0) / 2 + 80);
  }
  const far = m.beyond.find((f) => farKey(f) === id);
  if (far) reveal(m, far.here.X, farY(far), half(m), covered);
}
// Beside an open side the map is never empty: with no card in sight comes what is open, else the card nearest to there. at: where he
// looks as soon as the map stands. Says true when it moved.
function fill(m: Model, at: Look): boolean {
  const bare = isBare(m, at);
  const may = m.fills || m.auto;
  m.fills = !bare;
  if (!bare || !may) return false;
  const [k, tx, ty] = at;
  const far = (c: Chat) => Math.hypot(c.X * k + tx - (m.VW - m.side) / 2, c.Y * k + ty - m.VH / 2);
  const isHere = (id: string) => !isAway(m, id) && (m.byId.has(id.replace(/^done:/, '')) || !!trackAt(m, id) || m.talks.has(id) || m.beyond.some((f) => farKey(f) === id));
  const id = [m.sel, m.stands].find((x) => x && isHere(x)) ?? m.chats.filter((c) => isThere(m, c)).reduce((a, b) => (far(b) < far(a) ? b : a)).id; // not one that is leaving
  show(m, id, m.side);
  follow(m);
  return !m.auto;
}
// wide, high: half of its width and height on the map. Says true when the map moves for it.
function reveal(m: Model, x: number, y: number, wide: number, covered: number, high = 0): boolean {
  const room = m.VW - covered;
  if (room < 100) return false; // the side has the whole window
  const [k, tx, ty] = m.auto ? wanted(m) : (m.aim ?? [m.k, m.tx, m.ty]);
  const [sx, sy, w] = [x * k + tx, y * k + ty, wide * k];
  // One that is wider than the room shows its left end, where its name begins.
  const dx = sx - w < 24 || 2 * w > room - 48 ? 24 + w - sx : sx + w > room - 24 ? room - 24 - w - sx : 0;
  // Its upper edge stands clear of the sentence at the top left, its lower one of the tools; of a very high one the upper edge counts.
  const least = high * k + (isCut(m) || sx + dx - w < m.top.right + 14 ? m.top.bottom + ROOF : 20 + (m.isles ? TABS : 0));
  const dy = sy < Math.max(80, least) ? Math.max(80, least) - sy : Math.min(0, Math.max(least, low(m) - Math.max(90, high * k + 92)) - sy);
  if (Math.abs(dx) + Math.abs(dy) < 0.5) return false;
  m.back ??= { auto: m.auto, look: [k, tx, ty] };
  m.chosen = rests(m);
  m.auto = false;
  m.aim = [k, tx + dx, ty + dy];
  return true;
}
export function unreveal(m: Model): void {
  m.shows = null;
  if (!m.back) return;
  const { auto, look } = m.back;
  m.back = null;
  m.swift = 0.9;
  m.auto = auto;
  m.aim = auto ? null : look;
}

// Where the map lies at the size one looks at now when that card stands in the middle of what is free, or begins there when it is
// larger. That is the way he goes: the other way the map moves only when the card would not be whole.
function toCard(m: Model, c: Chat, sideways: boolean): [tx: number, ty: number] {
  const to = (goes: boolean, was: number, at: number, long: number, lo: number, hi: number, spare: number): number => {
    if (goes) return lo + Math.max(long, hi - lo) / 2 - at;
    const [a, b] = [at + was - long / 2, at + was + long / 2];
    return a >= lo - spare && b <= hi + spare ? was : clamp(was, lo + long / 2 - at, Math.max(lo + long / 2, hi - long / 2) - at);
  };
  const { k, tx, ty } = m;
  return [to(sideways, tx, c.X * k, 2 * half(m) * k, EDGE, rightOf(m) - EDGE, EDGE - SIDE), to(!sideways, ty, c.Y * k, withButtons(c) * k, m.top.bottom + ROOF, low(m) - FOOT, 0)];
}
// Goes to those that lie outside in that direction, at the size one looks at now: to the first of those who need him there, as the word
// names them, and when nobody does at most one window far. Says whether the map goes anywhere for it.
export function slideTo(m: Model, edge: Edge): boolean {
  const its = those(m, edge);
  if (!its.length) return false;
  const { k, tx, ty, VW, VH } = m;
  const far = (of: (b: (typeof its)[number]) => number, most: (...n: number[]) => number) => most(...its.map(of)) * k;
  const page = Math.max(VH / 2, VH - 220);
  const [asks] = needingAt(m, edge).chats;
  const to = asks && toCard(m, asks, edge === 'left' || edge === 'right');
  const [x, y] = to ?? [tx, ty];
  const right = asks ? rightOf(m) : VW; // who asks does not go under the open side
  byHand(m);
  m.chosen = true;
  m.swift = 0.9;
  if (edge === 'below') m.aim = [k, x, Math.max(to ? y : ty - page, low(m) - 120 - far((b) => b.y1, Math.max))];
  else if (edge === 'above') m.aim = [k, x, Math.min(to ? y : ty + page, m.top.bottom + 30 - far((b) => b.y0, Math.min))];
  else if (edge === 'left') m.aim = [k, Math.min(to ? x : tx + VW * 0.7, 40 - far((b) => b.x0, Math.min)), y];
  else m.aim = [k, Math.max(to ? x : tx - VW * 0.7, right - 40 - far((b) => b.x1, Math.max)), y];
  return Math.hypot(m.aim[1] - tx, m.aim[2] - ty) >= 1;
}
// A press at the same place soon after one on a word below the map goes on in its direction (sameWay). Says what the next press is measured
// by; null: this one means what it says. One that moved nothing does not begin the time again, or he would press without end.
export function slideAgain(m: Model, was: Pressed | null, now: Omit<Pressed, 'edge'>): Pressed | null {
  const edge = sameWay(was, now);
  if (!edge) return null;
  return slideTo(m, edge) ? { edge, ...now } : was;
}

/* ---------- one task alone, and back ---------- */

const windowOf = (m: Model): string => `${m.VW} ${m.VH}`;
export const lookNow = (m: Model): Look => (m.auto ? wanted(m) : (m.aim ?? [m.k, m.tx, m.ty]));
const isAt = (a: Look, b: Look): boolean => a.every((v, i) => Math.abs(v - b[i]!) < (i ? 0.5 : 0.0005));

// Whether all of that is in sight once the map stands.
export function sees(m: Model, b: Box, [k, tx, ty] = lookNow(m)): boolean {
  return b[0] * k + tx >= EDGE && b[2] * k + tx <= rightOf(m) - EDGE && b[1] * k + ty >= m.top.bottom && b[3] * k + ty <= low(m) - FOOT;
}
// A new task without a chat: the map goes only as far as it has to, until all of it is in sight.
export function toNew(m: Model, t: Isle): void {
  const look = lookNow(m);
  let k = look[0];
  let b = emptyBox(m, seatOf(t), k);
  while (k > LEAST && (b[2] - b[0]) * k > rightOf(m) - 2 * EDGE) b = emptyBox(m, seatOf(t), (k *= 0.9)); // beside an open side
  if (sees(m, b)) return;
  // About the middle of what he sees it gets no other size.
  const [mx, my] = [rightOf(m) / 2, m.VH / 2];
  const [tx, ty] = [mx - ((mx - look[1]) / look[0]) * k, my - ((my - look[2]) / look[0]) * k];
  const into = (was: number, lo: number, hi: number, from: number, to: number) => was + Math.max(0, from - (lo * k + was)) - Math.max(0, hi * k + was - to);
  forHim(m);
  [m.aim, m.swift, m.moving] = [[k, into(tx, b[0], b[2], EDGE, rightOf(m) - EDGE), into(ty, b[1], b[3], m.top.bottom + ROOF, low(m) - FOOT)], 0.9, true];
}
// The task comes as near as it fits, and all others go. Once more, and it comes near again.
export function toTask(m: Model, t: Isle): void {
  const fitIt = (b: Box) => fitBox(m, b);
  const at = lookNow(m);
  if (m.heard) {
    byHand(m); // while it shows who heard a sentence nobody goes
    return void ([m.aim, m.swift, m.moving] = [fitIt(around(groundsOf(m, t, seatOf(t)))), 0.9, true]);
  }
  const { back } = m.on ?? seenNow(m);
  m.on = { id: t.id, back, at, box: [0, 0, 1, 1], window: windowOf(m), side: m.side, aside: false, news: '', next: '' };
  const box = meet(m, fitIt);
  byHand(m);
  [m.aim, m.swift, m.moving] = [fitIt(box), 0.9, true];
  Object.assign(m.on, { at: m.aim, box });
}
// All of them, exactly as he saw them before, whoever came or went meanwhile: the words at the edge count who is out of sight. Only when it
// was the app that showed him all, and the window is another one since, all are fitted into it again. Says false when no task was alone.
export function fromTask(m: Model): boolean {
  if (!m.on || m.heard) return false;
  goBack(m, { back: m.on.back, on: null });
  return true;
}
// How he looks at the map now, and back to that.
export interface Seen {
  back: OnTask['back'];
  on: OnTask | null;
}
export const seenNow = (m: Model): Seen => ({ back: { look: lookNow(m), rest: rests(m), fits: m.fits, window: windowOf(m) }, on: m.on });
export function goBack(m: Model, { back, on }: Seen): void {
  const { look, rest, fits, window } = back;
  m.on = on;
  byHand(m);
  [m.swift, m.moving, m.chosen, m.fits] = [0.9, true, rest, fits];
  if ((rest || fits) && window !== windowOf(m)) {
    if (fits) refit(m, true);
    else [m.auto] = [true, settle(m, true)];
  } else m.aim = look;
}
// "Tidy up" on the free map, once the project has forgotten the places: all are placed anew and fitted in one movement. A task that is there
// alone stays so, fitted anew, and from there all of them are fitted too: what he saw before is gone.
export function allAnew(m: Model): void {
  const { on } = m;
  if (!on || m.heard) return fitTo(m, 'all');
  layout(m);
  const t = m.isles?.all.find((q) => q.id === on.id);
  m.on = { ...on, back: { ...on.back, fits: true, window: '' } }; // another one: ⌘Z goes back to what this one knows
  if (t) toTask(m, t);
}
// What is open belongs to another task than the one that is on: that one comes. Who stands beside the task as a small card is there already.
export function bring(m: Model, id: string): void {
  const [c] = chatsOf(m, id);
  const t = c && isleOf(m, c);
  if (t && isAway(m, id) && !chatsOf(m, id).some((q) => isSmall(m, q.id))) toTask(m, t);
}
function isAway(m: Model, id: string): boolean {
  const its = onIsle(m) ? chatsOf(m, id) : [];
  return its.length > 0 && !its.some((c) => isOn(m, c));
}
// In each frame. He removed the task, writes the name of another one, or has another window now: as long as he did not move the map
// himself, the task stays all in sight. It moves over for the side only where that covers a part of it, and never gets small for it.
function stayOn(m: Model): void {
  const on = m.on!;
  const t = m.isles?.all.find((q) => q.id === on.id);
  if (!t || !isShown(t)) return void fromTask(m);
  const names = m.naming && m.isles!.all.find((q) => q.id === m.naming!.id);
  if (names && names !== t && names.at) return toTask(m, names);
  if (on.side === m.side && on.window === windowOf(m)) return;
  const [was, still] = [on.side, isAt(m.aim ?? [m.k, m.tx, m.ty], on.at)];
  const covers = m.side > was && on.box[2] * on.at[0] + on.at[1] > rightOf(m) - EDGE;
  const again = on.window !== windowOf(m) || (covers ? fitBox(m, on.box)[0] >= ASIDE : on.aside);
  [on.side, on.window] = [m.side, windowOf(m)];
  if (!still || !again) return;
  toTask(m, t);
  m.on!.aside = m.side > 0;
}
const ASIDE = 0.85;
