// How one looks at the map: at all of it, as near as it fits, until the hand takes over. A small map is shown in a closer way
// before its words get small. The sentence at the top left stays free.
import { farKey, farY } from './beyond';
import { bend } from './calm';
import { bounds, layout } from './layout';
import { calm, clamp, level, mix, wide, type Look, type Model } from './model';
import { HEAD } from '../hands/places';
import { half, winged } from './paths';
import { countRows, recountRows } from './rows';
import { grown, width, wrap } from './text';
import { opens } from './world';

const [LEAST, MOST] = [0.12, 2.6];

export const SMALL = 0.93; // it opens as large as it was drawn, and never smaller than this by itself: 13 px are 12 then
const FULL = 1;

// What the map wants to show by itself: all of it if that can be read, else the part where most goes on, at full size.
export function wanted(m: Model): Look {
  const f = fitted(m);
  m.over = !m.all && f[0] < SMALL;
  if (!m.over) return f;
  const [x0, y0, x1, y1] = m.seen!;
  const pad = mix(m, 22, 44);
  const k = clamp((m.VW - 2 * pad) / (x1 - x0), SMALL, FULL);
  const top = m.top.bottom + 26;
  const [w, h] = [m.VW - 2 * pad, m.VH - top - 60];
  // Where one looks first is in the window, with him beside it if there is room for both.
  const o = m.byId.get(m.first ?? '');
  const mid = (o?.y ?? m.him.y) * k;
  const right = o ? (o.x + half(m)) * k + pad : 0;
  const tx = (x1 - x0) * k <= w ? pad + (w - (x0 + x1) * k) / 2 : Math.min(pad - x0 * k, m.VW - right);
  const ty = (y1 - y0) * k <= h ? top + (h - (y0 + y1) * k) / 2 : clamp(m.VH * 0.52 - mid, m.VH - 60 - y1 * k, top - y0 * k);
  // What asks him does not lie under the tools.
  const h1 = o?.is === 'chat' ? (o.h ?? 0) : 0;
  const over = o ? (o.y + h1 / 2) * k + ty - (m.VH - 72) : 0;
  // As much of what stands above it as there is room for: its agents, and what they are for.
  const crown = o?.is === 'chat' && m.unfolded === o.id ? Math.max(o.U, ...o.parts.filter((p) => p.half === 'up' && p.n).map((p) => p.head + (o.titles! > 0.5 ? 72 : 12) * m.Z)) : h1 / 2;
  const above = Math.max(h1 / 2, Math.min(crown, (m.VH - 72 - top) / k - h1 / 2));
  const under = o ? top - ((o.y - above) * k + ty) : 0; // nor below the sentence at the top
  return [k, tx, under > 0 ? ty + under : over > 0 ? ty - Math.min(over, -under) : ty];
}

// spare: px below it that have to be free too.
export function fitted(m: Model, spare = 0): Look {
  const b = bounds(m);
  b[3] += spare;
  const s = m.seen;
  const [x0, y0, x1, y1] = (m.seen = s ? [Math.min(s[0], b[0]), Math.min(s[1], b[1]), Math.max(s[2], b[2]), Math.max(s[3], b[3])] : b);
  const pad = mix(m, 22, 44);
  const w = m.VW - 2 * pad;
  const below = (top: number): Look => {
    const h = m.VH - top - 60;
    const k = clamp(Math.min(w / (x1 - x0), h / (y1 - y0)), LEAST, 1.12);
    return [k, pad + (w - (x0 + x1) * k) / 2, top + (h - (y0 + y1) * k) / 2];
  };
  const a = below(26);
  const free = (f: Look) => m.VW - pad - (x1 * f[0] + f[1]);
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
    return even(below(92));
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
  m.KF = v;
  m.Z = grown(m, 14) / 14;
}
// The name of a group is the hand it is moved by: 26 px high, and 5 px from the card, however small the map is.
const headFor = (m: Model, k: number) => (m.bunches.length ? Math.max(HEAD, 31 / k) : HEAD);
export const anew = (m: Model) => {
  m.seen = null;
  m.step = { right: 0, below: false };
};

// Fits all at once, in the roomiest way that can be read. soft: the look glides there.
export function settle(m: Model, soft = false): void {
  if (!m.auto) return;
  for (const c of m.chats) c.kept = 0;
  if (!soft) m.lettering = null;
  const [was, alive]: [Look, boolean] = [[m.k, m.tx, m.ty], m.alive];
  m.alive = false;
  m.rows = 0; // its size is chosen without the list
  // While it opens, who stands above what he placed is found anew each time: from the places of the app, as large as they are now.
  // Else each try begins with what the map remembered before the first one.
  const from = opens(m) ? null : m.laid;
  const layAll = () => {
    m.laid = from;
    layout(m);
  };
  setScale(m, 1);
  m.head = HEAD;
  if (!m.all) {
    for (const l of [0, 1]) {
      setLevel(m, l);
      layAll();
      anew(m);
      if (fitted(m)[0] >= SMALL) break;
    }
  } else for (let l = 0; l < 3; l++) {
    setLevel(m, l);
    layAll();
    anew(m);
    const k = fitted(m)[0];
    if (k < 0.9 && l < 2) continue;
    for (let i = 0, q = steps(k); i < 4 && q < 0.93 && q !== m.KF; i++) {
      setScale(m, q);
      layAll();
      anew(m);
      q = Math.min(q, steps(fitted(m)[0]));
      anew(m);
    }
    for (let i = 0; i < 6 && headFor(m, fitted(m)[0]) > m.head + 1; i++) {
      m.head = headFor(m, fitted(m)[0]) * 1.02;
      layAll();
      anew(m);
    }
    break;
  }
  countRows(m, from);
  m.aim = null;
  m.still = soft ? 0 : 9;
  [m.k, m.tx, m.ty] = soft ? was : wanted(m);
  m.swift = soft ? 0.9 : 0;
  m.alive = soft && alive;
}

// One step. Says true while it moves.
export function look(m: Model): boolean {
  m.swift = Math.max(0, m.swift - m.dt);
  if (!m.held && (m.rowsOf !== m.unfolded || (m.recount && m.auto))) recountRows(m);
  if (m.loose > 0) {
    // A row went: what was in sight before does not hold the map.
    m.loose -= m.dt;
    m.moving = true;
    if (m.auto) anew(m);
  }
  if (m.shows) follow(m);
  const to = m.auto ? wanted(m) : m.aim;
  if (m.auto && to) {
    const closer = m.all ? to[0] < 0.86 && (m.level < 2 || steps(to[0]) < m.KF || headFor(m, to[0]) > m.head * 1.05) : m.level === 0 && fitted(m)[0] < SMALL;
    m.low = closer ? m.low + m.dt : 0;
    if (m.low > 0.6) {
      m.low = 0;
      if (m.level < 2) setLevel(m, m.level + 1);
      else {
        setScale(m, Math.min(m.KF, steps(to[0])));
        m.head = Math.max(m.head, headFor(m, to[0]) * 1.02);
      }
      m.moving = m.recount = true;
    }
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
  const e = 1 - Math.exp(-m.dt * (m.auto && !m.swift ? 2.6 : 7));
  m.k *= (to[0] / m.k) ** e;
  m.tx += (to[1] - m.tx) * e;
  m.ty += (to[2] - m.ty) * e;
  m.still = 0;
  return true;
}

export function byHand(m: Model): void {
  m.shows = null;
  m.auto = false;
  m.aim = null;
  m.back = null;
  m.still = 0;
}
export function pan(m: Model, dx: number, dy: number): void {
  byHand(m);
  m.tx += dx;
  m.ty += dy;
}
// Farther ends where all of it is in the window.
const whole = (m: Model, n: number, by: number): boolean => {
  if (by >= 1 || n > fitted(m)[0] * 1.002) return false;
  [m.auto, m.all, m.back, m.shows, m.swift] = [true, true, null, null, 0.9];
  return true;
};
export function zoomAt(m: Model, x: number, y: number, by: number): void {
  const n = clamp(m.k * by, LEAST, MOST);
  if (whole(m, n, by)) return;
  m.tx = x - ((x - m.tx) * n) / m.k;
  m.ty = y - ((y - m.ty) * n) / m.k;
  m.k = n;
  byHand(m);
}
export function zoomTo(m: Model, by: number): void {
  const [k, tx, ty] = m.aim ?? [m.k, m.tx, m.ty];
  const n = clamp(k * by, LEAST, MOST);
  if (whole(m, n, by)) return;
  const [x, y] = [m.VW / 2, m.VH / 2];
  byHand(m);
  m.aim = [n, x - ((x - tx) * n) / k, y - ((y - ty) * n) / k];
}
export function goTo(m: Model, x: number, y: number): void {
  const k = Math.max(1.15, m.k * 1.3);
  byHand(m);
  m.aim = [k, m.VW / 2 - x * k, m.VH / 2 - y * k];
}
export function fit(m: Model): void {
  m.shows = null;
  m.auto = m.all = true;
  m.back = null;
  settle(m, true);
}

// The map only moves for the side when what was pressed would lie under it. It may move itself while it unfolds, or be off its
// way in a window of another size: so look() asks until it stands. covered: px at the right.
export function show(m: Model, id: string, covered: number): void {
  m.shows = { id, covered };
}
function follow(m: Model): void {
  const { id, covered } = m.shows!;
  if (!m.moving) m.shows = null;
  const o = m.byId.get(id.replace(/^done:/, ''));
  const t = m.talks.get(id);
  if (o?.is === 'agent' && !o.listed) reveal(m, o.x, o.y, 170, covered);
  else if (o) {
    const c = o.is === 'agent' ? o.chat : o; // it stands in the list under the card
    reveal(m, c.X, c.Y, half(m), covered, (c.h ?? 0) / 2);
  }
  else if (t) reveal(m, Math.max(t.a.X, t.b.X), (t.a.Y + t.b.Y) / 2, half(m), covered);
  const far = m.beyond.find((f) => farKey(f) === id);
  if (far) reveal(m, far.here.X, farY(far), half(m), covered);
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
  const least = high * k + (sx + dx - w < m.top.right + 14 ? m.top.bottom + 14 : 20);
  const dy = sy < Math.max(80, least) ? Math.max(80, least) - sy : Math.min(0, Math.max(least, m.VH - Math.max(90, high * k + 72)) - sy);
  if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
  m.back ??= { auto: m.auto, look: [k, tx, ty] };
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

// The chats that lie outside the window, and where to look for them.
export type Edge = 'above' | 'below' | 'left' | 'right';
export function outside(m: Model): { edge: Edge; n: number; id: string }[] {
  const out = new Map<Edge, { n: number; id: string; far: number }>();
  for (const c of [...m.chats, ...m.far.map((f) => ({ id: `beyond:${farKey(f)}`, x: f.here.x, y: farY(f), h: f.h }))]) {
    const [x, y, w, h] = [c.x * m.k + m.tx, c.y * m.k + m.ty, half(m) * m.k, ((c.h ?? 0) / 2) * m.k];
    const far: [Edge, number][] = [['above', -(y + h - 40)], ['below', y - h - m.VH + 40], ['left', -(x + w - 40)], ['right', x - w - m.VW + 40]];
    const [edge, by] = far.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (by <= 0) continue;
    const had = out.get(edge);
    if (!had) out.set(edge, { n: 1, id: c.id, far: by });
    else out.set(edge, { n: had.n + 1, ...(by < had.far ? { id: c.id, far: by } : { id: had.id, far: had.far }) });
  }
  return [...out].map(([edge, { n, id }]) => ({ edge, n, id }));
}
// Slides to one that lies outside, at the size one looks at now.
export function slideTo(m: Model, x: number, y: number): void {
  byHand(m);
  m.aim = [m.k, m.VW / 2 - x * m.k, m.VH / 2 - y * m.k];
}
