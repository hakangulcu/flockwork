// How one looks at the map: at all of it, as near as it fits, until the hand takes over: that goes as far out as it likes, and stays
// there. A small map is shown in a closer way before its words get small. The sentence at the top left stays free.
import { farKey, farY } from './beyond';
import { bend } from './calm';
import { bounds, layout } from './layout';
import { SIDE, askingAt, isBare, isCut, isWhole, low, rests, rightOf, sameWay, those, type Edge, type Pressed } from './edge';
import type { OnMap } from '../../../heard';
import { calm, clamp, level, mix, one, viewOf, wide, type Agent, type Before, type Chat, type Focus, type Gaps, type Look, type Model, type Msg } from './model';
import type { Id } from '../../../../shared/protocol';
import { BUNCH, HEAD, isPair } from '../hands/places';
import { lookAtNames, newNames } from './names';
import { half, winged } from './paths';
import { asIfStill, countRows, newsOf, recountRows } from './rows';
import { grown, width, wrap } from './text';
import { askers, failedAt, failedOnes, opens, silentOnes } from './world';

const [LEAST, MOST] = [0.1, 2.6];
type Box = [x0: number, y0: number, x1: number, y1: number];
const around = (all: readonly Box[]): Box => [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];

export const SMALL = 0.93; // down to here no letter grows, and 13 px are 12
const WHOLE = 11.95; // px of a word on the screen: when it would be smaller, all of the map cannot be read
const CUTS = [0.84, 0.8, 0.76, 0.72, 0.68]; // how small a map is drawn that is cut: letters and cards grow against it
const NAMED = 80; // of the map: a card down to below its name
const [ROOF, FOOT, EDGE] = [22, 88, 24]; // px that stay free below the sentence, above the lower edge, at the sides

// What the map wants to show by itself: all of it if that can be read, else the part that he needs, with letters that he can read.
export function wanted(m: Model): Look {
  if (m.byName) return lookAtNames(m);
  const f = fitted(m);
  return isCut(m) ? part(m) : f;
}
const cutSize = (m: Model): number => (one(m, 'type-least') + 0.3) / grown(m, 14);

function chatOf(m: Model, id: Id): Chat | undefined {
  const c = m.byId.get(id);
  return c?.is === 'chat' ? c : undefined;
}
// Who has to be in the window: who waits longest for him, else who failed last, else who has the newest word, else where most goes on.
// While he looks it is another one only when somebody else asks or failed, or when who wrote the newest word does not stand there
// whole: the map does not move with each word.
function focus(m: Model): Focus | null {
  const c = askers(m)[0] ?? m.chats.filter((q) => q.now.state === 'crashed').sort((a, b) => failedAt(b) - failedAt(a))[0];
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
  const far = (c: Chat) => Math.hypot(c.X - first.X, c.Y - first.Y);
  const come = m.chats.filter((c) => !there.includes(c) && (c.works || c.asks !== null)).sort((a, b) => far(a) - far(b));
  let all = around(there.map(card));
  let any = false;
  for (const c of come) {
    const more = around([all, card(c)]);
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
const freeOf = (m: Model): number => m.VW - (m.heard ? m.room : 0);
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
  const a = below(26);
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
      see(m.him.x + (Math.abs(m.him.y - c.y) < 1 ? 0 : 60), c.y - said - 8);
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

// Fits all at once, in the roomiest way that can be read. soft: the look glides there.
export function settle(m: Model, soft = false): void {
  if (!m.auto) return;
  const { byName } = m;
  m.byName = null;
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
    layout(m);
  };
  setScale(m, 1);
  m.head = HEAD;
  for (let l = 0; l < 3; l++) {
    setLevel(m, l);
    layAll();
    anew(m);
    let k = fitted(m)[0];
    if (k < 0.9 && isTall(m)) m.tight = true;
    if (k < 0.9 && l < 2) continue;
    anew(m);
    k = shrink(m, k, layAll);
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
  if (byName && m.cut) {
    m.byName = byName; // another window: he goes on looking at all of it
    layout(m);
  } else if (m.heard && m.cut) {
    m.byName = newNames(); // all who heard it, also on a map that is lit as it opens
    layout(m);
  }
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
  if (m.byName) lookAtNames(m);
  if (m.chosen && !(m.byName ? m.byName.over : m.cut && !canRead(m))) [m.auto, m.back] = [true, null];
  settle(m);
}
const [GLIDES, WAITS] = [1.2, 0.6]; // s
// While the day goes on it goes over to that way in one step, and the look glides there.
function goOver(m: Model, { KF, rows, ...way }: Way): void {
  for (const c of m.chats) c.kept = 0;
  setScale(m, KF);
  Object.assign(m, way);
  m.rows = Math.min(m.rows, rows);
  anew(m);
  [m.auto, m.moving, m.recount, m.low] = [true, true, true, 0];
  m.loose = GLIDES; // the cards glide to their new size: how large they were does not count
}
// A map that is cut can be read as a whole again after somebody went, or a card got smaller. To find that out it is laid out several
// times: once for all changes within WAITS, and never in between.
function wayBack(m: Model): Way | null {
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
  m.swift = Math.max(0, m.swift - m.dt);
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
  if (m.shows) follow(m);
  if (m.auto) m.chosen = false;
  if (m.clock < m.turned) m.moving = true; // a map that stands has no clock, and the next pinch waits for it
  if (m.auto) m.answered = null;
  const answered = m.answered && !m.back && !m.held ? m.answered : null;
  if (!m.byName && m.cut && (m.auto || answered)) {
    const way = wayBack(m);
    if (way) goOver(m, way);
  }
  let to = m.auto ? wanted(m) : (m.aim ?? (answered && withoutGaps(m, answered)));
  if (m.side && !m.held && fill(m, to ?? [m.k, m.tx, m.ty])) to = m.aim;
  if (m.auto && to && !m.byName) {
    const [k] = to;
    const other = !m.cut && m.loose <= 0 && (!isRead(m, k) || (k < 0.86 && (m.level < 2 || steps(k) < m.KF || headFor(m, k) > m.head * 1.05)));
    m.low = other ? m.low + m.dt : 0;
    if (m.low > WAITS) goOver(m, asOpened(m));
  }
  if (!to) {
    m.still++;
    return false;
  }
  const d = Math.abs(to[0] - m.k) * 900 + Math.abs(to[1] - m.tx) + Math.abs(to[2] - m.ty);
  if (d < 0.4 || !m.alive) {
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
  m.aim = m.back = m.answered = m.returns = null;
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
// Where the zoom ends: -1 it goes no farther out, 1 no nearer. From the view by names both ways are open.
export function endOf(m: Model): -1 | 0 | 1 {
  const k = m.auto ? m.k : (m.aim?.[0] ?? m.k);
  return m.byName ? 0 : k <= LEAST ? -1 : k >= MOST ? 1 : 0;
}
const TURN = 430; // ms
function turn(m: Model): void {
  [m.back, m.shows, m.aim, m.low, m.still, m.moving] = [null, null, null, 0, 0, true];
  [m.swift, m.turned] = [0.9, m.clock + TURN];
}
function toNames(m: Model): void {
  turn(m);
  [m.byName, m.auto] = [newNames(), true];
}
// Out of it in one step, because a card between the two sizes would be large and empty: to the chat nearest to that point, all of it.
function toRead(m: Model, x: number, y: number): void {
  const far = (c: Chat) => Math.hypot(c.x * m.k + m.tx - x, c.y * m.k + m.ty - y);
  const [c] = [...m.chats].sort((a, b) => far(a) - far(b));
  if (!c) return;
  const [sx, sy, k] = [c.x * m.k + m.tx, c.y * m.k + m.ty, cutSize(m)];
  const [X, Y, w, h] = asIfStill(m, () => {
    m.byName = null;
    layout(m);
    return [c.X, c.Y, half(m) * k, (c.h! / 2) * k] as const;
  });
  turn(m);
  [m.byName, m.auto, m.chosen] = [null, false, true];
  m.aim = [k, clamp(sx, w + 30, m.VW - w - 30) - X * k, Math.max(m.top.bottom + ROOF + h, Math.min(sy, low(m) - 92 - h)) - Y * k];
}
// And farther out: all of it as it stands in the size of reading, in the middle, one step smaller than it would fit. Everybody is in sight
// before and after it, so nobody is lost, and from there it goes on as from any other place.
const OUT = 0.8;
function toFar(m: Model): void {
  const top = m.top.bottom + ROOF;
  const [w, h] = [freeOf(m) - 2 * EDGE, m.VH - top - FOOT];
  const [x0, y0, x1, y1] = asIfStill(m, () => {
    m.byName = null;
    layout(m);
    return bounds(m);
  });
  const k = clamp(Math.min(w / (x1 - x0), h / (y1 - y0), cutSize(m)) * OUT, LEAST, MOST);
  turn(m);
  [m.byName, m.auto, m.chosen, m.fills] = [null, false, false, false];
  m.aim = [k, EDGE + (w - (x0 + x1) * k) / 2, top + (h - (y0 + y1) * k) / 2];
}
export function zoomAt(m: Model, x: number, y: number, by: number): void {
  if (m.clock < m.turned) return; // the same pinch that brought him here
  if (m.byName) return by > 1.004 ? toRead(m, x, y) : by < 0.996 ? toFar(m) : undefined;
  const n = clamp(m.k * by, LEAST, MOST);
  m.tx = x - ((x - m.tx) * n) / m.k;
  m.ty = y - ((y - m.ty) * n) / m.k;
  m.k = n;
  byHand(m);
}
export function zoomTo(m: Model, by: number): void {
  if (m.byName) return by > 1 ? toRead(m, m.VW / 2, m.VH / 2) : toFar(m);
  const [k, tx, ty] = m.aim ?? [m.k, m.tx, m.ty];
  const n = clamp(k * by, LEAST, MOST);
  const [x, y] = [m.VW / 2, m.VH / 2];
  byHand(m);
  m.aim = [n, x - ((x - tx) * n) / k, y - ((y - ty) * n) / k];
}
export function goTo(m: Model, x: number, y: number): void {
  if (m.byName) return toRead(m, x * m.k + m.tx, y * m.k + m.ty);
  const k = Math.min(MOST, Math.max(1.15, m.k * 1.3));
  byHand(m);
  m.aim = [k, m.VW / 2 - x * k, m.VH / 2 - y * k];
}
// All of it: as it is when it can be read, else by names, and from there back.
export function fit(m: Model): void {
  if (m.heard) return anewOf(m);
  if (m.byName && (m.auto || !canRead(m))) {
    turn(m); // back to what he saw, as it was
    [m.byName, m.auto] = [null, true];
    return;
  }
  allOf(m);
}
function allOf(m: Model): void {
  if (!m.auto || !m.cut) {
    [m.byName, m.auto, m.back, m.shows] = [null, true, null, null];
    settle(m, true);
  }
  if (m.cut) toNames(m);
}

// Who heard a sentence (m.heard): all of the map beside the answer, as it opens and with Fit.
function anewOf(m: Model): void {
  m.auto = false;
  allOf(m);
}
const LOOKS = ['auto', 'chosen', 'byName', 'back', 'k', 'tx', 'ty', 'cut', 'tight', 'level', 'KF', 'head', 'rows', 'seen', 'step', 'focus', 'fills', 'laid', 'rooms', 'stood'] as const satisfies readonly (keyof Before)[];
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
    [m.byName, m.answered, m.low] = [null, null, 0];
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
  m.shows = { id, covered };
}
// Of a list of agents: the chat of the one that stands first in it (ListSide.tsx).
function firstIn(m: Model, id: string): Chat | undefined {
  if (id === 'silent') return silentOnes(m)[0]?.chat;
  return m.chats.find((c) => c.now.state === 'crashed') ?? failedOnes(m).sort((a, b) => (b.end ?? 0) - (a.end ?? 0))[0]?.chat;
}
// An agent, with the card of its chat: while that lies outside neither of them is drawn. ITS_NAME: px of the screen beside its dot. With no
// room for both beside each other only the card comes; above each other as much of the way to the agent as has room.
const ITS_NAME = 180;
function withItsChat(m: Model, a: Agent, covered: number): void {
  const c = a.chat;
  const [H, h] = [half(m), (c.h ?? 0) / 2];
  const [x, y] = [a.x - c.x + c.X, a.y - c.y + c.Y];
  const k = m.auto ? wanted(m)[0] : (m.aim?.[0] ?? m.k);
  const [x0, x1] = [Math.min(c.X - H, x - ITS_NAME / k), Math.max(c.X + H, x + ITS_NAME / k)];
  if ((x1 - x0) * k > m.VW - covered - 2 * EDGE) return reveal(m, c.X, c.Y, H, covered, h);
  const long = Math.max(2 * h, (low(m) - 92 - m.top.bottom - ROOF) / k);
  const [y0, y1] = [Math.max(Math.min(c.Y - h, y - 24), c.Y + h - long), Math.min(Math.max(c.Y + h, y + 24), c.Y - h + long)];
  reveal(m, (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, covered, (y1 - y0) / 2);
}
function follow(m: Model): void {
  const { id, covered } = m.shows!;
  if (!m.moving) m.shows = null;
  const o = id === 'silent' || id === 'failed' ? firstIn(m, id) : m.byId.get(id.replace(/^done:/, ''));
  const t = m.talks.get(id);
  if (o?.is === 'agent' && !o.listed && !m.byName) withItsChat(m, o, covered);
  else if (o) {
    const c = o.is === 'agent' ? o.chat : o; // it stands in the list under the card
    reveal(m, c.X, c.Y, half(m), covered, (c.h ?? 0) / 2);
  }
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
  const isHere = (id: string) => m.byId.has(id.replace(/^done:/, '')) || m.talks.has(id) || m.beyond.some((f) => farKey(f) === id);
  const id = [m.sel, m.stands].find((x) => x && isHere(x)) ?? m.chats.filter((c) => c.vis > 0.5).reduce((a, b) => (far(b) < far(a) ? b : a)).id; // not one that is leaving
  show(m, id, m.side);
  follow(m);
  return !m.auto;
}
// wide, high: half of its width and height on the map.
function reveal(m: Model, x: number, y: number, wide: number, covered: number, high = 0): void {
  const room = m.VW - covered;
  if (room < 100) return; // the side has the whole window
  const [k, tx, ty] = m.auto ? wanted(m) : (m.aim ?? [m.k, m.tx, m.ty]);
  const [sx, sy, w] = [x * k + tx, y * k + ty, wide * k];
  // One that is wider than the room shows its left end, where its name begins.
  const dx = sx - w < 24 || 2 * w > room - 48 ? 24 + w - sx : sx + w > room - 24 ? room - 24 - w - sx : 0;
  // Its upper edge stands clear of the sentence at the top left, its lower one of the tools; of a very high one the upper edge counts.
  const least = high * k + (isCut(m) || sx + dx - w < m.top.right + 14 ? m.top.bottom + ROOF : 20);
  const dy = sy < Math.max(80, least) ? Math.max(80, least) - sy : Math.min(0, Math.max(least, low(m) - Math.max(90, high * k + 92)) - sy);
  if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
  m.back ??= { auto: m.auto, look: [k, tx, ty] };
  m.chosen = rests(m);
  m.auto = false;
  m.aim = [k, tx + dx, ty + dy];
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
  return [to(sideways, tx, c.X * k, 2 * half(m) * k, EDGE, rightOf(m) - EDGE, EDGE - SIDE), to(!sideways, ty, c.Y * k, c.h! * k, m.top.bottom + ROOF, low(m) - FOOT, 0)];
}
// Goes to those that lie outside in that direction, at the size one looks at now: to the one of them who waits longest for him, and when
// nobody there asks at most one window far. Says whether the map goes anywhere for it.
export function slideTo(m: Model, edge: Edge): boolean {
  const its = those(m, edge);
  if (!its.length) return false;
  const { k, tx, ty, VW, VH } = m;
  const far = (of: (b: (typeof its)[number]) => number, most: (...n: number[]) => number) => most(...its.map(of)) * k;
  const page = Math.max(VH / 2, VH - 220);
  const [asks] = askingAt(m, edge);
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
