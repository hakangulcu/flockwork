// How one looks at the map: at all of it, as near as it fits, until the hand takes over. A small map is shown in a closer way
// before its words get small. The sentence at the top left stays free.
import { bounds, layout } from './layout';
import { clamp, mix, type Look, type Model } from './model';
import { half, winged } from './paths';
import { grown, width } from './text';

const [LEAST, MOST] = [0.12, 2.6];

function fitted(m: Model): Look {
  const b = bounds(m);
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
    if (!winged(m, c, 'L')) {
      see(c.x - half(m), c.y - c.U);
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
const anew = (m: Model) => {
  m.seen = null;
  m.step = { right: 0, below: false };
};

// Fits all at once, in the roomiest way that can be read. soft: the look glides there.
export function settle(m: Model, soft = false): void {
  if (!m.auto) return;
  const [was, alive]: [Look, boolean] = [[m.k, m.tx, m.ty], m.alive];
  m.alive = false;
  setScale(m, 1);
  for (let l = 0; l < 3; l++) {
    setLevel(m, l);
    layout(m);
    anew(m);
    const k = fitted(m)[0];
    if (k < 0.9 && l < 2) continue;
    for (let i = 0, q = steps(k); i < 4 && q < 0.93 && q !== m.KF; i++) {
      setScale(m, q);
      layout(m);
      anew(m);
      q = Math.min(q, steps(fitted(m)[0]));
      anew(m);
    }
    break;
  }
  layout(m);
  m.aim = null;
  m.still = soft ? 0 : 9;
  [m.k, m.tx, m.ty] = soft ? was : fitted(m);
  m.swift = soft ? 0.9 : 0;
  m.alive = soft && alive;
}

// One step. Says true while it moves.
export function look(m: Model): boolean {
  m.swift = Math.max(0, m.swift - m.dt);
  const to = m.auto ? fitted(m) : m.aim;
  if (m.auto && to) {
    m.low = to[0] < 0.86 ? m.low + m.dt : 0;
    if (m.low > 0.6) {
      m.low = 0;
      if (m.level < 2) setLevel(m, m.level + 1);
      else setScale(m, steps(to[0]));
      m.moving = true;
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
    return m.low > 0 && (m.level < 2 || steps(to[0]) !== m.KF);
  }
  const e = 1 - Math.exp(-m.dt * (m.auto && !m.swift ? 2.6 : 7));
  m.k *= (to[0] / m.k) ** e;
  m.tx += (to[1] - m.tx) * e;
  m.ty += (to[2] - m.ty) * e;
  m.still = 0;
  return true;
}

function byHand(m: Model): void {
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
export function zoomAt(m: Model, x: number, y: number, by: number): void {
  const n = clamp(m.k * by, LEAST, MOST);
  m.tx = x - ((x - m.tx) * n) / m.k;
  m.ty = y - ((y - m.ty) * n) / m.k;
  m.k = n;
  byHand(m);
}
export function zoomTo(m: Model, by: number): void {
  const [k, tx, ty] = m.aim ?? [m.k, m.tx, m.ty];
  const n = clamp(k * by, LEAST, MOST);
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
  m.auto = true;
  m.back = null;
  settle(m, true);
}

// The map only moves for the side when what was pressed would lie under it. wide: half of its width on the map.
export function reveal(m: Model, x: number, y: number, wide: number, covered: number): void {
  const room = m.VW - covered;
  const [sx, sy, w] = [x * m.k + m.tx, y * m.k + m.ty, wide * m.k];
  const dx = sx + w > room - 24 ? room - 24 - w - sx : sx - w < 24 ? 24 + w - sx : 0;
  const dy = sy < 80 ? 80 - sy : sy > m.VH - 90 ? m.VH - 90 - sy : 0;
  if (!dx && !dy) return;
  m.back ??= { auto: m.auto, look: [m.k, m.tx, m.ty] };
  m.auto = false;
  m.aim = [m.k, m.tx + dx, m.ty + dy];
}
export function unreveal(m: Model): void {
  if (!m.back) return;
  m.swift = 0.9;
  m.auto = m.back.auto;
  if (!m.auto) m.aim = m.back.look;
  m.back = null;
}
