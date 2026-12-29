// The head of a group: where its name stands, and where it goes on standing while the upper edge cuts the frame, as the heads in a long
// list do. Else nobody could tell what a frame is. In px of the window.
import { isLoose, low, roof } from './edge';
import { headOf } from './groups';
import { lerp, one, smooth, type Chat, type Frame, type Model } from './model';
import { across, grown } from './text';

const UNDER = 11; // below its letters
const LARGEST = 17; // letters of one that stands at the edge
// So much of the window below the edge it takes then.
export const STUCK = LARGEST + UNDER;
const LIFT = 30; // and so much lower the edge is for the cards of that group (edge.ts): their words begin clear of it

export interface HeadLine {
  high: number;
  two: number; // 1: with what he ordered below the name
  big: number; // px of the letters: of its name, and of the others
  small: number;
  y: number; // on which the name stands
}
export function headLine(m: Model, f: Pick<Frame, 'root' | 'y0'>): HeadLine {
  const least = one(m, 'type-least');
  const high = headOf(m) * m.k * 0.94;
  const sized = (from: number, size: number, most: number) => Math.max(least, Math.min(Math.max(from, grown(m, size) * m.k), high * most));
  const two = f.root.his && f.root.order && high > 41 ? smooth(0, 1, m.orders) : 0;
  const [big, small] = [sized(15, 17, 0.8), sized(13, 14, 0.75)];
  return { high, two, big, small, y: f.y0 * m.k + m.ty + lerp(high / 2 + big * 0.36, high / 2 / (m.deal?.tall ?? 1) - 4, two) };
}

export interface StuckHead {
  y: number; // on which its name stands
  end: number; // where the ground of it ends
  size: readonly [big: number, small: number];
}
// null: its head stands where it belongs, or none does. It gives way to a question that he can answer there, and goes with the frame.
export function stuckOf(m: Model, f: Frame): StuckHead | null {
  if (!isLoose(m)) return null;
  const from = roof(m, f.x0 * across(m) + m.tx);
  const { y, big, small, high } = headLine(m, f);
  if (high < one(m, 'type-least') || y - big >= from) return null;
  const [end, size] = [from + STUCK, [Math.min(LARGEST, big), Math.min(14, small)] as const];
  if (end + 4 > f.y1 * m.k + m.ty) return null;
  const Y = (v: number) => v * m.k + m.ty;
  const asks = (c: Chat) => m.near > 0.02 && c.group === f.root && c.asks !== null && c.vis > 0.02 && Y(c.y + c.askY) >= from && Y(c.y + c.askY) < low(m) && Y(c.y - c.h! / 2) < end + LIFT;
  return m.chats.some(asks) ? null : { y: from + LARGEST, end, size };
}
// Where they stand now.
export const stuckAt = (m: Model): (readonly [x0: number, x1: number, end: number])[] =>
  m.frames.flatMap((f) => {
    const at = stuckOf(m, f);
    return at ? [[f.x0 * across(m) + m.tx, f.x1 * across(m) + m.tx, at.end] as const] : [];
  });
// How far below the upper edge of the window that chat begins for its words: null: there is no such head.
export function headed(m: Model, c: Chat | null): number | null {
  const f = c?.group && m.frames.find((q) => q.root === c.group);
  const at = f ? stuckOf(m, f) : null;
  return at ? at.end - STUCK + LIFT - 20 : null;
}
// px that a card of a group needs more above it to stand clear of such a head.
export const forHead = (c: Chat): number => (c.group ? LIFT : 0);
