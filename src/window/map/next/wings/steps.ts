// What a card says at the size it has on the screen. It gets smaller with the map, in both directions alike, and its letters do not: so the
// farther out he goes, the less stands on it. Each detail has a size of its own at which it comes, one after the other, and goes a little
// later on the way back. The name is there first and stays in its place. No drawing here (paint.ts).
import { clamp, lerp, one, smooth, type Chat, type Ladder, type Model, type Detail } from './model';
import { half } from './paths';
import { cut, farAt, grown, widthAt } from './text';

export const GAP = 1.08; // so much smaller than the size at which it comes a detail goes
export const CLOSE = 1.035; // the same for what stands in letters that would not have room much farther out, or would go together with something else
export const LINE = 14.5; // px from one line of small words to the next
const [LOW, SLIM] = [17, 60]; // px: a card that is lower or narrower has only its sign
export const hasName = (m: Model, h: number, k = m.k): boolean => h * k >= LOW && 2 * half(m) * k >= SLIM;
const [LEAST, SMALL, LARGE] = [11, 90, 100]; // px of the letters on a card that is narrower than SMALL; they are 12 from LARGE on
const MIDDLE = [0.46, 0.77] as const; // of the size at which all can be read: from the first one on a long name leaves the middle of its card, and at the second one it stands as near
export const BESIDE = 36; // px of the first row beside its words: the sign of the account, that at the corner, and the space between them
const [TIGHTEST, SIGN] = [80, 14]; // px: a card at which its name may need two lines; and what the sign at its corner takes

// Letters of a small card, at least; larger ones as soon as the map draws them so. size: as near, on the map.
export const lettersAt = (m: Model, k: number, size: number): number => Math.max(Math.round(clamp(LEAST + (2 * half(m) * k - SMALL) / (LARGE - SMALL), LEAST, LEAST + 1) * 10) / 10, grown(m, size) * k);

export interface Named {
  size: number;
  lines: string[];
  y: number; // px of the window from the upper edge of the card to the foot of its first line
  step: number; // and from one line to the next
  sign: number; // signAt
}
// px of the window from the upper edge of a card to the middle of the sign at its corner: as high as the words of its first row stand near.
export const signAt = (h: number, k: number): number => Math.max(Math.min(9.5, (h * k) / 2), 33 * k - 4.5);
// Its name when the map is drawn k large: where it stands near, or a little higher where the second line needs that.
export function nameAt(m: Model, h: number, k: number, name: string, weight: number): Named {
  const [H, pad, high] = [half(m), one(m, 'card-pad'), h * k];
  const size = lettersAt(m, k, one(m, 'type-name'));
  const step = Math.max(size + 1.5, 24 * m.Z * k);
  const isLong = widthAt(m, name, LEAST, weight) > TIGHTEST * (1 - pad / H) - SIGN;
  const [top, foot] = [size * 0.72 + 2, high - size * 0.25 - 1.5]; // its first line may not stand higher, nor its last one lower
  // Where it stands near. One that may need two lines has both in the middle of a low card, and goes there bit by bit.
  const near = (39 + 24 * m.Z) * k;
  const mid = Math.min(near, (high - step) / 2 + size * 0.36, foot - step);
  const y = Math.max(Math.min(top, high / 2 + size * 0.36), Math.min(isLong ? lerp(mid, near, smooth(...MIDDLE, k / farAt(m))) : near, foot));
  const sign = signAt(h, k);
  const whole = 2 * (H - pad) * k;
  // Below its sign a line has all of the width.
  const room = (at: number) => whole - (at - size * 0.75 > sign + 7 ? 0 : SIGN);
  const words = name.split(' ');
  const fits = (n: number) => widthAt(m, words.slice(0, n).join(' '), size, weight) <= room(y);
  if (fits(words.length)) return { size, lines: [name], y, step, sign };
  if (words.length < 2 || y + step > foot + 0.01) return { size, lines: [cut(m, name, size, weight, room(y))], y, step, sign };
  let n = words.length - 1;
  while (n > 1 && !fits(n)) n--;
  return { size, lines: [cut(m, words.slice(0, n).join(' '), size, weight, room(y)), cut(m, words.slice(n).join(' '), size, weight, room(y + step))], y, step, sign };
}

// From the last line of its name to the first one below it, and from there to the next, in px of the window.
export const below = (m: Model, k: number): number => Math.max(LINE + 0.5, (8 + 21 * m.Z) * k);
export const apart = (m: Model, k: number): number => Math.max(LINE, 21 * m.Z * k);

export const DETAILS: readonly Detail[] = ['state', 'account', 'name', 'row', 'foot', 'all'];
const EACH = 1.04; // from one to the next
const SAYS = 100; // px: on a narrower card no sentence says anything
const FOOT = 5; // px from the foot of a line to the edge of its card, at least
// Of the size at which all can be read. One turn of the wheel does not reach from one of these to the next.
const AT = { account: 0.77, name: 0.8, row: 0.87, foot: 0.945, low: 0.955, late: 0.975 };
// short: how it stands, in the fewest words. speaks: whether it has a sentence that says what it does or what came of it.
export function ladderOf(m: Model, c: Chat, name: string, weight: number, short: string, speaks: () => boolean): Ladder {
  const { t } = c;
  const [h, most, near] = [t.h, c.asks !== null ? 3 : 2, farAt(m)];
  const of = [c.now, name, weight, short, h, most, near, half(m), m.Z, m.heard, t.name.length, t.say[0], t.foot.length, t.foot[0]?.text, t.foot[1]?.text, t.end];
  if (c.ladder && c.ladder.of.every((x, i) => x === of[i])) return c.ladder;
  const has = !!t.foot.length || !!t.end;
  const footTop = has ? h - 20 - (t.foot.length && t.end ? 24 * m.Z : 0) : h;
  // Does the n-th line below its name have room, also below all of its name where that stands there? above: the line of its foot is there too.
  const fits = ({ y, step, lines }: Named, k: number, n: number, above: boolean): boolean => {
    const at = y + Math.max((lines.length - 1) * step, k * CLOSE < near * AT.name ? 0 : (t.name.length - 1) * 24 * m.Z * k) + below(m, k) + (n - 1) * apart(m, k);
    return at + (above ? 13 : FOOT) <= (above ? footTop : h) * k;
  };
  // A card with a foot and no line for anything else has its sentence where the foot comes to stand: then that comes last.
  const isLow = has && speaks() && !fits(nameAt(m, h, near * 0.93, name, weight), near * 0.93, 1, true);
  // The least size at which each line of its sentence stands well, and at which its first row stands clear above its name, which then has
  // all of its width. Each comes at a larger one, so that it still does when it goes.
  const from = Array.from({ length: most }, () => Infinity);
  let clear = near * 0.93;
  const least = SAYS / (2 * half(m));
  for (let k = clear, [lines, isClear] = [most, true]; k * GAP > least && (lines || isClear); k /= 1.035) {
    const named = nameAt(m, h, k, name, weight);
    while (lines && !fits(named, k, lines, has && !isLow && k > (near * AT.foot) / GAP)) lines--;
    for (let n = 0; n < lines; n++) from[n] = k;
    isClear &&= named.y - named.size * 0.75 >= named.sign + 9;
    if (isClear) clear = k;
  }
  const wide = 2 * (half(m) - one(m, 'card-pad'));
  const foot = t.foot.reduce((x, f) => x + widthAt(m, f.text, 12, f.is === 'work' ? 600 : 400), 0) / (wide - 16 * (t.foot.length - 1));
  const late = isLow || foot * GAP > near * AT.foot;
  // Its account stands there whole or not yet. One with no room beside the state comes when the first row is as near.
  const whole = Math.max(clear, (widthAt(m, c.account, 12, 500) + widthAt(m, short, 12, 600) + BESIDE) / wide);
  const account = whole * CLOSE > near * AT.account ? near * AT.late : Math.min(whole * GAP, near * AT.account);
  const top = { account, name: near * AT.name, row: near * AT.row, foot: near * (late ? 1 : AT.foot), all: near * (isLow ? AT.low : CLOSE) };
  // The others in their order, and none at the size of another one.
  const taken = Object.values(top);
  const free = (at: number): number => {
    let k = at;
    for (let i = 0; i < 40 && taken.some((t) => Math.max(t, k) / Math.min(t, k) < EACH); i++) k *= 1.01;
    taken.push(k);
    return k;
  };
  const says: number[] = [];
  for (const k of from) {
    const at = Math.max(k * GAP, least);
    if (at < near * 0.9) says.push(free(at));
  }
  const state = free(Math.max(clear * GAP, Math.min(says[0] ?? 0, near * 0.7)));
  return (c.ladder = { of, says, state, ...top, gaps: { account: clamp(account / whole, CLOSE, GAP), name: CLOSE, row: CLOSE, foot: late ? CLOSE : GAP, all: CLOSE } });
}
