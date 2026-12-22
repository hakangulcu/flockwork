// The small wing of a card: each agent a dot on a bow at its right, and a curve to each that is at work, as the map draws them.
// The first stands in the middle, the next above and below in turn, so who is there stays when others come. Pure.
import type { Id } from '../../shared/protocol';

export interface Dot {
  id: Id;
  is: 'working' | 'late' | 'done' | 'failed' | 'stopped';
}
export interface Wing {
  w: number;
  h: number; // the edge of the card is at x = 0, its middle at h / 2
  dots: (Dot & { x: number; y: number })[];
  curves: { id: Id; d: string; late: boolean }[];
}

const STEP = 8; // between two dots
const MOST = 22; // on one bow
const BOW = 12; // between two bows
const BOWS = 5; // more would leave no room for the card, which says the number
const FAR = 50; // from the card to the first bow
const EDGE = 40; // of the card, above and below its middle, where curves begin
const R = 4; // room for a dot

const over = (d: Dot) => d.is === 'done' || d.is === 'stopped';
// Where there is no room for all, those that are over go first.
export const upTo = (room: number, dots: readonly Dot[]): readonly Dot[] => (dots.length > room ? [...dots.filter((d) => !over(d)), ...dots.filter(over)].slice(0, room) : dots);

export function wingOf(them: readonly Dot[]): Wing {
  const all = upTo(BOWS * MOST, them);
  const bows = Math.ceil(all.length / MOST);
  const rows = Math.min(all.length, MOST);
  const h = rows * STEP + 2 * R;
  const dots = all.map((dot, i) => {
    const row = i % MOST;
    const y = Math.ceil(row / 2) * STEP * (row % 2 ? -1 : 1) + (rows % 2 ? 0 : STEP / 2);
    return { ...dot, x: round(FAR + Math.floor(i / MOST) * BOW - Math.min(24, 0.006 * y * y)), y: h / 2 + y };
  });
  const curves = dots.flatMap(({ id, is, x, y }) => {
    if (is !== 'working' && is !== 'late') return [];
    const y0 = round(h / 2 + Math.max(-EDGE, Math.min(EDGE, (y - h / 2) * 0.12)));
    return [{ id, late: is === 'late', d: `M0 ${y0}C${round(x * 0.62)} ${y0} ${round(x * 0.45)} ${y} ${x} ${y}` }];
  });
  return { w: FAR + Math.max(0, bows - 1) * BOW + R, h, dots, curves };
}
const round = (n: number) => Math.round(n * 10) / 10;
