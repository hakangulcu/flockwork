// One task alone: a press on its tab or on its name brings it as near as it fits. All others fade out, and nobody changes place. Who of them
// talked with it stays: at his own place where both fit, else as a small card beside the task. camera.ts has the way there and back.
import type { Id } from '../../../../shared/protocol';
import type { Vendor } from '../../../calm/parts';
import type { Box } from '../hands/column';
import { BUNCH } from '../hands/places';
import { farKey } from './beyond';
import { around, groundsOf, isAtWork, isShown, isleBy, isleOf, isleOfOlder, meets, seatOf, titleOf, withKids, type Isle } from './free';
import { ease, type Chat, type Look, type Model, type Talk } from './model';
import { half } from './paths';
import { brokenIn, trackAt } from './tracks';
import { TOLD, brokenOnes, endedOnes, failedOnes } from './world';

export interface OnTask {
  id: Id;
  back: { look: Look; rest: boolean; fits: boolean; window: string }; // the view from before, and of which window it was
  at: Look; // where the camera went for it: he moved the map since when it stands elsewhere
  box: Box; // what it brought into the window
  window: string; // that was free then
  side: number; // px of it that the side covered
  aside: boolean; // it moved over for the side
  news: string; // who talked with it, and where all stand
  next: string; // the same as it was a frame ago
}
// A chat of another task that talked with the one that is on.
export interface Related {
  id: Id;
  here: Id; // the chat of the task that is on with which it talked last
  own: boolean; // it stands at its own place; else a small card stands for it beside the task
  dx: number; // that card, from the middle of the other one
  dy: number;
  a: number;
  off: boolean; // it goes
  direct: boolean; // nothing stands between the two: one short line
  corner: boolean; // that line goes down (or up) from the right end of the other card, and then to the right
}
export const TABS = 38; // px of the map that the row of tabs takes
const MOST = 4; // of these chats: the newest
const OWN = 0.9; // how near both have to be, or the chat does not stand at its own place

// While it shows who heard a sentence all of them are there.
export const onIsle = (m: Model): Isle | undefined => (m.on && !m.heard ? m.isles?.all.find((t) => t.id === m.on!.id) : undefined);
export function isOn(m: Model, c: Chat): boolean {
  const t = onIsle(m);
  return !t || isleOf(m, c) === t || m.related.some((g) => g.id === c.id && g.own && !g.off);
}
// Whether it counts as on the map: not who only leaves, nor who comes back.
export const isThere = (m: Model, c: Chat): boolean => (onIsle(m) ? isOn(m, c) : c.vis > 0.5);
// Between two of whom one belongs to the task that is on, and both are drawn.
export function talkIsOn(m: Model, t: Talk): boolean {
  const on = onIsle(m);
  return !on || (isOn(m, t.a) && isOn(m, t.b) && [t.a, t.b].some((c) => isleOf(m, c) === on));
}
export function crossesTasks(m: Model, t: Talk): boolean {
  const on = onIsle(m);
  return !!on && (isleOf(m, t.a) === on) !== (isleOf(m, t.b) === on);
}

// Whose something on the map is.
export function chatsOf(m: Model, id: string): Chat[] {
  const talk = m.talks.get(id);
  if (talk) return [talk.a, talk.b];
  const two = m.bunches.find((b) => BUNCH + b.id === id);
  if (two) return two.chats;
  const job = trackAt(m, id);
  if (job) return [job.lead];
  const far = m.beyond.find((f) => farKey(f) === id.replace(/^beyond:/, ''));
  if (far) return [far.here];
  const bare = (id.startsWith(TOLD) ? id.slice(TOLD.length) : id).replace(/^(?:done:|you\|)/, '').replace(/:all$/, '');
  const o = m.byId.get(m.within.get(bare) ?? bare);
  return o ? [o.is === 'agent' ? o.chat : o] : [];
}
// Whether what he points at is there to be seen. The small cards are asked for apart (paint.ts).
export function isThereToPress(m: Model, id: string): boolean {
  const on = onIsle(m);
  if (!on) return true;
  const name = isleBy(m, id);
  if (name) return name === on || m.related.some((g) => g.own && !g.off && m.isles!.of.get(g.id) === name);
  const older = isleOfOlder(m, id);
  if (older) return older === on;
  const talk = m.talks.get(id);
  if (talk) return talkIsOn(m, talk);
  const its = chatsOf(m, id);
  return its.some((c) => (id.startsWith('you|') ? isleOf(m, c) === on : isOn(m, c)));
}
export const isSmall = (m: Model, id: Id): boolean => !!onIsle(m) && m.related.some((g) => g.id === id && !g.own && !g.off);

/* ---------- who talked with it ---------- */

export const smallHigh = (m: Model): number => 88 * m.Z;
const smallBox = (m: Model, g: Related, here: Chat): Box => [here.X + g.dx - half(m), here.Y + g.dy - smallHigh(m) / 2, here.X + g.dx + half(m) - (g.direct ? 40 : 0), here.Y + g.dy + smallHigh(m) / 2];
type Fit = (b: Box) => Look;

// The newest four, each with the chat of the task with which it talked last.
function pairsOf(m: Model, on: Isle): [Chat, Chat][] {
  const found = new Map<Chat, Chat>();
  for (const t of [...m.talks.values()].filter((q) => crossesTasks(m, q)).sort((a, b) => b.last - a.last)) {
    const [here, other] = isleOf(m, t.a) === on ? [t.a, t.b] : [t.b, t.a];
    if (!found.has(other) && found.size < MOST) found.set(other, here);
  }
  return [...found];
}
// Finds a place for them, and says what all of that takes. fit: the look that shows such a box; null: the map stays, so only who is in
// sight can stand at his own place.
export function meet(m: Model, fit: Fit | null): Box {
  const [on, H] = [onIsle(m)!, half(m)];
  const there = groundsOf(m, on, seatOf(on));
  let box = around(there);
  const had = new Map(m.related.filter((g) => !g.off).map((g) => [g.id, g]));
  const cardOf = (c: Chat): Box => [c.X - H - 10, c.Y - (c.h ?? 100) / 2 - 34, c.X + H + 10, c.Y + (c.h ?? 100) / 2 + 10];
  const inSight = (b: Box) => b[0] * m.k + m.tx > 0 && b[2] * m.k + m.tx < m.VW - m.side && b[1] * m.k + m.ty > m.top.bottom && b[3] * m.k + m.ty < m.VH - 90;
  const next: Related[] = [];
  const put = (g: Related, c: Chat, here: Chat) => {
    there.push(g.own ? cardOf(c) : smallBox(m, g, here));
    // Nothing comes to stand on the line between two that stand below each other.
    if (g.own && Math.abs(c.X - here.X) < H) there.push([here.X - H, Math.min(c.Y, here.Y), here.X + H - 44, Math.max(c.Y, here.Y)]);
    box = around([box, there.at(-1)!, g.own ? cardOf(c) : smallBox(m, g, here)]);
    next.push(g);
  };
  const beside: [Chat, Chat][] = [];
  for (const [c, here] of pairsOf(m, on)) {
    const was = had.get(c.id);
    // Left of the name its line would run over that. And the task never gets small for it.
    const own = !fit && was ? was.own : c.X >= on.him.X && (fit ? fit(around([box, cardOf(c)]))[0] >= OWN : inSight(cardOf(c)));
    if (own) put({ id: c.id, here: here.id, own, dx: 0, dy: 0, a: 1, off: false, direct: true, corner: false }, c, here);
    else beside.push([c, here]);
  }
  for (const [c, here] of beside) {
    const was = had.get(c.id);
    // Nor does it stay where somebody came to stand between the two.
    const stays = !fit && was?.here === here.id && !meets([smallBox(m, was, here)], there, 0) && (!was.direct || isFreeWay(m, here, there)(was));
    const at = stays ? was : besideOf(m, here, there, box, fit);
    put({ id: c.id, here: here.id, own: false, ...pick(at), a: was && !was.own && was.dx === at.dx && was.dy === at.dy ? was.a : 0, off: false }, c, here);
  }
  m.related = [...next, ...m.related.filter((g) => !g.own && g.a > 0.02 && !next.some((n) => n.id === g.id && n.a === g.a)).map((g) => ({ ...g, off: true }))];
  return box;
}
const pick = ({ dx, dy, direct, corner }: Pick<Related, 'dx' | 'dy' | 'direct' | 'corner'>) => ({ dx, dy, direct, corner });
// Whether nothing stands between the two when the small card stands there.
type Way = Pick<Related, 'dx' | 'dy' | 'corner'>;
function isFreeWay(m: Model, here: Chat, there: readonly Box[]): (w: Way) => boolean {
  const [H, h, gh] = [half(m), here.h ?? 100, smallHigh(m)];
  const others = there.filter((b) => !(b[0] >= here.X - H - 40 && b[2] <= here.X + H + 40 && b[1] >= here.Y - h / 2 - 40 && b[3] <= here.Y + h / 2 + 40));
  return (w) => {
    const q: Box = [here.X + w.dx - H, here.Y + w.dy - gh / 2, here.X + w.dx + H - 40, here.Y + w.dy + gh / 2];
    const down = w.dy > 0;
    if (w.corner) {
      const [x, y] = [here.X + H - 20, here.Y + w.dy];
      return !meets([[x - 8, down ? here.Y + h / 2 + 4 : y, x + 8, down ? y : here.Y - h / 2 - 4], [x, y - 8, q[0] - 4, y + 8]], others, 0);
    }
    const way: Box = w.dx ? [here.X + H + 4, Math.min(here.Y, here.Y + w.dy) - 6, q[0] - 4, Math.max(here.Y, here.Y + w.dy) + 6] : [here.X - H + 20, down ? here.Y + h / 2 + 4 : q[3] + 4, here.X - H + 48, down ? q[1] - 4 : here.Y - h / 2 - 4];
    return w.dx <= 2 * H + 260 && !meets([way], others, 0);
  };
}
// The nearest free place for the small card: right of the chat with which it talked, below or above it, else farther out.
function besideOf(m: Model, here: Chat, there: readonly Box[], box: Box, fit: Fit | null): Pick<Related, 'dx' | 'dy' | 'direct' | 'corner'> {
  const [H, h, gh] = [half(m), here.h ?? 100, smallHigh(m)];
  const ways: Way[] = [];
  const add = (dx: number, dy: number, corner = false) => ways.push({ dx, dy, corner });
  const both = (from: number, step: number, f: (y: number) => void) => {
    for (let y = from; y <= 900; y += step) for (const s of y ? [1, -1] : [1]) f(s * y);
  };
  for (const d of [90, 130, 180]) both(0, 30, (y) => add(2 * H + d, y));
  both(64, 24, (y) => add(0, y + (Math.sign(y) * (h + gh)) / 2));
  both(0, 30, (y) => add(box[2] + 90 + H - here.X, y));
  both(h / 2 + 50 + gh / 2, 20, (y) => add(2 * H + 30, y, true));
  const at = (w: Way): Box => [here.X + w.dx - H, here.Y + w.dy - gh / 2, here.X + w.dx + H - 40, here.Y + w.dy + gh / 2];
  const isDirect = isFreeWay(m, here, there);
  const now = fit?.(box)[0] ?? 1;
  const far = (w: Way) => Math.hypot(w.dx ? w.dx - 2 * H : 0, w.dx ? 1.4 * w.dy : Math.abs(w.dy) - h / 2);
  const cost = (w: Way) => far(w) + (fit ? 1800 * (now - fit(around([box, at(w)]))[0]) : 0) + (isDirect(w) ? (w.corner ? 90 : 0) : w.corner ? 1e6 : 420);
  const [best] = ways.filter((w) => !meets([at(w)], there, 30)).map((w) => ({ w, c: cost(w) })).sort((a, b) => a.c - b.c);
  const w = best?.w ?? { dx: 2 * H + 130, dy: 0, corner: false };
  return { ...w, direct: isDirect(w) };
}

// In each frame: who comes and who goes. Who talks with it anew while he looks comes too, once all stand.
export function glideOn(m: Model): void {
  const on = onIsle(m);
  for (const t of m.isles?.all ?? []) ease(m, t, 'seen', !on || t === on ? 1 : 0, 9);
  if (on && !m.held && on.at) {
    const news = JSON.stringify([pairsOf(m, on).map(([c, here]) => [c.id, here.id]), on.roots.flatMap(withKids).map((c) => [c.id, ...[c.X, c.Y, c.h ?? 0].map(Math.round)])]);
    if (!m.on!.news) m.on!.news = news;
    else if (news !== m.on!.news && news === m.on!.next) [m.on!.news] = [news, meet(m, null)];
    else if (news !== m.on!.news) m.moving = true;
    m.on!.next = news;
  }
  for (const g of m.related) ease(m, g, 'a', on && !g.off ? 1 : 0, 9);
  if (m.related.some((g) => (g.off || !on) && g.a < 0.02)) m.related = m.related.filter((g) => on && !g.off || g.a >= 0.02);
}

/* ---------- the row of tabs ---------- */

export type TabSign = 'asks' | 'failed' | 'ended' | 'works' | null;
export interface Tab {
  id: Id;
  name: string;
  other: boolean;
  sign: TabSign; // of what needs him most: a question at the end of a turn needs him too
  vendor: Vendor; // of who is at work
}
export function tabsOf(m: Model): Tab[] {
  const bad = new Set([...brokenOnes(m).map((c) => c.id), ...failedOnes(m).map((a) => a.chat.id), ...m.chats.filter((c) => brokenIn(m, c).length > 0).map((c) => c.id)]);
  const ended = new Set(endedOnes(m).map((c) => c.id));
  return (m.isles?.all ?? []).filter(isShown).map((t) => {
    const its = m.offline ? [] : t.roots.flatMap(withKids); // not connected nobody knows
    const works = its.find(isAtWork);
    const sign = its.some((c) => c.asks !== null) ? 'asks' : its.some((c) => bad.has(c.id)) ? 'failed' : its.some((c) => ended.has(c.id)) ? 'ended' : works ? 'works' : null;
    return { id: t.id, name: titleOf(t), other: t.other, sign, vendor: works?.vendor ?? null };
  });
}
