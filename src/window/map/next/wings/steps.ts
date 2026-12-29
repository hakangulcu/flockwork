// What a card says at the size it has on the screen. It gets smaller with the map, in both directions alike, and its letters do not: so the
// farther out he goes, the less stands on it. Each detail has a size of its own at which it comes, one after the other, and goes a little
// later on the way back. The name is there first and stays in its place. No drawing here (paint.ts).
import { clamp, lerp, one, smooth, type Chat, type Ladder, type Model } from './model';
import { half } from './paths';
import { cut, farAt, grown, widthAt } from './text';

export const GAP = 1.08; // so much smaller than the size at which it comes a detail goes
export const CLOSE = 1.035; // the same for what stands in letters that would not have room much farther out
export const LINE = 14.5; // px from one line of small words to the next
const [LOW, SLIM] = [17, 60]; // px: a card that is lower or narrower has only its sign
export const hasName = (m: Model, h: number, k = m.k): boolean => h * k >= LOW && 2 * half(m) * k >= SLIM;
const [LEAST, SMALL, LARGE] = [11, 90, 100]; // px of the letters on a card that is narrower than SMALL; they are 12 from LARGE on
const MIDDLE = [0.48, 0.82] as const; // of the size at which all can be read: from the first one on a long name leaves the middle of its card, and at the second one it stands as near
const [TIGHTEST, SIGN] = [80, 14]; // px: a card at which its name may need two lines; and what the sign at its corner takes

// Letters of a small card, at least; larger ones as soon as the map draws them so. size: as near, on the map.
export const lettersAt = (m: Model, k: number, size: number): number => Math.max(Math.round(clamp(LEAST + (2 * half(m) * k - SMALL) / (LARGE - SMALL), LEAST, LEAST + 1) * 10) / 10, grown(m, size) * k);

export interface Named {
  size: number;
  lines: string[];
  y: number; // px of the window from the upper edge of the card to the foot of its first line
  step: number; // and from one line to the next
  sign: number; // to the middle of the sign at its corner
}
// Its name when the map is drawn k large: where it stands near, or a little higher where the second line needs that.
export function nameAt(m: Model, h: number, k: number, name: string, weight: number): Named {
  const [H, pad, high] = [half(m), one(m, 'card-pad'), h * k];
  const size = lettersAt(m, k, one(m, 'type-name'));
  const step = Math.max(size + 1.5, 24 * m.Z * k);
  const isLong = widthAt(m, name, LEAST, weight) > TIGHTEST * (1 - pad / H) - SIGN;
  const top = size * 0.72 + 2;
  // Where it stands near. One that may need two lines has both in the middle of a low card, and goes there bit by bit.
  const near = (39 + 24 * m.Z) * k;
  const mid = Math.min(near, (high - step) / 2 + size * 0.36);
  const y = Math.max(Math.min(top, high / 2 + size * 0.36), isLong ? lerp(mid, near, smooth(...MIDDLE, k / farAt(m))) : Math.min(near, high - 3.5));
  const sign = Math.max(Math.min(9.5, high / 2), 33 * k - 4.5);
  const whole = 2 * (H - pad) * k;
  // Below its sign a line has all of the width.
  const room = (at: number) => whole - (at - size * 0.75 > sign + 7 ? 0 : SIGN);
  const words = name.split(' ');
  const fits = (n: number) => widthAt(m, words.slice(0, n).join(' '), size, weight) <= room(y);
  if (fits(words.length)) return { size, lines: [name], y, step, sign };
  if (words.length < 2 || top + step + 3 > high) return { size, lines: [cut(m, name, size, weight, room(y))], y, step, sign };
  let n = words.length - 1;
  while (n > 1 && !fits(n)) n--;
  return { size, lines: [cut(m, words.slice(0, n).join(' '), size, weight, room(y)), cut(m, words.slice(n).join(' '), size, weight, room(y + step))], y, step, sign };
}

// From the last line of its name to the first one below it, and from there to the next, in px of the window.
export const below = (m: Model, k: number): number => Math.max(LINE + 0.5, (8 + 21 * m.Z) * k);
export const apart = (m: Model, k: number): number => Math.max(LINE, 21 * m.Z * k);

const EACH = 1.04; // from one to the next
const SAYS = 100; // px: on a narrower card no sentence says anything
// short: how it stands, in the fewest words. speaks: it has a sentence that says what it does or what came of it.
export function ladderOf(m: Model, c: Chat, name: string, weight: number, short: string, speaks: boolean): Ladder {
  const [small, near] = [one(m, 'type-small'), farAt(m)];
  const [h, most] = [c.t.h, c.asks !== null ? 3 : 2];
  const key = [name, weight, short, c.account, h, m.KF, m.F, m.Z, c.t.name.length, c.t.say.length, c.t.foot.map((f) => f.text), c.t.end, most, speaks].join('|');
  if (c.ladder?.key === key) return c.ladder;
  const has = !!c.t.foot.length || !!c.t.end;
  const footTop = has ? h - 20 - (c.t.foot.length && c.t.end ? 24 * m.Z : 0) : h;
  // With so many lines of its name: does the n-th line below it have room? above: the line of its foot is there too.
  const fits = (k: number, n: number, above: boolean): boolean => {
    const { y, step, lines } = nameAt(m, h, k, name, weight);
    const at = y + Math.max((lines.length - 1) * step, (c.t.name.length - 1) * 24 * m.Z * k) + below(m, k) + (n - 1) * apart(m, k);
    return at + (above ? 13 : 3.5) <= (above ? footTop : h) * k;
  };
  // A card with a foot and no line for anything else has its sentence where the foot comes to stand: then that comes last.
  const isLow = has && speaks && !fits(near * 0.93, 1, true);
  const from = (n: number): number => {
    let at = Infinity;
    for (let k = near * 0.93; k * 2 * half(m) >= SAYS; k /= 1.02) {
      if (!fits(k, n, has && !isLow && k > near * 0.86)) break; // the line of its foot is there from then on
      at = k;
    }
    return at;
  };
  // From where on its first row stands clear above its name, which then has all of its width.
  let clear = near * 0.7;
  for (let k = clear; k > 0.08; k /= 1.02) {
    const { y, size, sign } = nameAt(m, h, k, name, weight);
    if (y - size * 0.75 < sign + 9) break;
    clear = k;
  }
  const wide = 2 * (half(m) - one(m, 'card-pad'));
  const foot = c.t.foot.reduce((x, f) => x + widthAt(m, f.text, 12, f.is === 'work' ? 600 : 400), 0) / (wide - 16 * (c.t.foot.length - 1));
  const late = isLow || foot * 1.08 > near * 0.93;
  const top = { account: clamp((widthAt(m, c.account, 12, 500) + widthAt(m, short, 12, 600) + 42) / wide, Math.max(0.5, clear * EACH * 1.01), near * 0.78), name: near * 0.83, row: near * 0.88, foot: late ? near : near * 0.93, all: isLow ? near * 0.955 : near * CLOSE };
  // The others in their order, and none at the size of another one.
  const taken = Object.values(top);
  const free = (at: number): number => {
    let k = at;
    for (let i = 0; i < 40 && taken.some((t) => Math.max(t, k) / Math.min(t, k) < EACH); i++) k *= 1.01;
    taken.push(k);
    return k;
  };
  const says: number[] = [];
  for (let n = 1; n <= most; n++) {
    const at = from(n);
    if (at < near * 0.9) says.push(free(at));
  }
  const state = free(Math.max(clear, Math.min(says[0] ?? 0, near * 0.7)));
  return (c.ladder = { key, says, state, ...top, footGap: late ? CLOSE : GAP });
}
