// The map's layout and line routing, ported from the approved prototype (design/prototype.html).
// Pure: takes plain data, returns boxes and polylines. Keep it close to the prototype's code.

export type Pt = [number, number];

export interface MapChat {
  id: string;
  project: string;
  task: string | null; // an open task, or null for a shared chat
  parent: string | null;
  tall: boolean; // the card shows a permission box
  subs: number; // chips under the card
}

export interface MapMsg {
  id: string;
  a: string; // from chat id
  b: string; // to chat id
  order: number; // newer is larger
}

export interface MapInput {
  view: string; // 'all' or a project id
  projects: { id: string }[];
  tasks: { id: string; project: string }[]; // open tasks only, in display order
  chats: MapChat[]; // live chats only (not in a done task)
  suggested: { id: string; project: string }[]; // suggested tasks
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  root?: boolean;
  proj?: boolean;
  port?: boolean;
  suggest?: boolean;
  reg?: Box;
}

export interface Region extends Box {
  t: string; // task id
}

export interface MapPair<M extends MapMsg = MapMsg> {
  k: string;
  from: string;
  to: string;
  m: M; // the newest message of the pair
  n: number;
}

export interface Route<M extends MapMsg = MapMsg> {
  p: MapPair<M>;
  pts: Pt[];
  px: number;
  py: number;
  ar: string;
}

export interface Layout<M extends MapMsg = MapMsg> {
  pos: Record<string, Box>; // chat ids, 'proj:<id>', 'port:<id>', 'sug:<id>'
  regs: Region[];
  rs: Route<M>[];
  x0: number;
  y0: number;
  w: number;
  h: number;
  n: number;
}

export const W = 252;
export const PROJ_W = 330;
export const PORT_H = 44;
export const SUGGEST_H = 112;
export const SUGGEST_W = 300;
const GX = 24;
const GY = 88;
const PAD = 20;
const HEAD = 52;

export const nodeH = (c: MapChat) => 106 + (c.tall ? 28 : 0);
export const key = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a);

export function projH(input: MapInput, projectId: string): number {
  const tasks = input.tasks.filter((t) => t.project === projectId).length;
  const lone = input.chats.some((c) => c.project === projectId && !c.task) ? 1 : 0;
  return 112 + 22 * Math.max(1, tasks + lone);
}

// Which two boxes a message connects in this view, or null when it is not drawn.
export function ends(input: MapInput, m: MapMsg, chat: (id: string) => MapChat | undefined): [string, string] | null {
  const a = chat(m.a);
  const b = chat(m.b);
  if (!a || !b) return null;
  if (input.view === 'all') return a.project === b.project ? null : ['proj:' + a.project, 'proj:' + b.project];
  if (a.project !== input.view && b.project !== input.view) return null;
  return [a.project === input.view ? a.id : 'port:' + a.project, b.project === input.view ? b.id : 'port:' + b.project];
}

// One line per pair of boxes, newest first; only the six newest unless `all`.
export function pairs<M extends MapMsg>(input: MapInput, msgs: M[], all = false): MapPair<M>[] {
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const chat = (id: string) => byId.get(id);
  const map = new Map<string, MapPair<M>>();
  for (const m of [...msgs].sort((x, y) => x.order - y.order)) {
    const e = ends(input, m, chat);
    if (!e) continue;
    const k = key(e[0], e[1]);
    const o = map.get(k);
    map.set(k, { k, from: e[0], to: e[1], m, n: (o?.n ?? 0) + 1 });
  }
  const l = [...map.values()].sort((x, y) => y.m.order - x.m.order);
  return all ? l : l.slice(0, 6);
}

interface Item {
  w: number;
  h: number;
  mid?: boolean;
  put: (x: number, y: number) => void;
}

export function build<M extends MapMsg>(input: MapInput, cols: number, ps: MapPair<M>[]): Layout<M> {
  const pos: Record<string, Box> = {};
  const regs: Region[] = [];
  const items: Item[] = [];
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const chat = (id: string) => byId.get(id);
  const kids = (id: string) => input.chats.filter((c) => c.parent === id);
  const sib = (t: string) =>
    ps.filter((p) => {
      const a = chat(p.from);
      const b = chat(p.to);
      return a && b && a.task === t && a.parent && a.parent === b.parent;
    }).length;
  const node = (c: MapChat, x: number, y: number, root: boolean, reg?: Box): Box => (pos[c.id] = { x, y, w: W, h: nodeH(c), root, reg });

  if (input.view === 'all') {
    for (const p of input.projects) {
      const h = projH(input, p.id);
      items.push({
        w: PROJ_W,
        h,
        put: (x, y) => {
          const o: Box = (pos['proj:' + p.id] = { x, y, w: PROJ_W, h, root: true, proj: true });
          o.reg = o;
        },
      });
    }
  } else {
    const cs = input.chats.filter((c) => c.project === input.view);
    for (const t of input.tasks.filter((t) => t.project === input.view)) {
      const mine = cs.filter((c) => c.task === t.id);
      const roots = mine.filter((c) => !mine.some((k) => k.id === c.parent));
      if (!roots.length) continue;
      const wide = (c: MapChat): number => {
        const k = kids(c.id);
        return k.length ? Math.max(W, k.reduce((s, x) => s + wide(x), 0) + GX * (k.length - 1)) : W;
      };
      const deep = (c: MapChat): number => nodeH(c) + (kids(c.id).length ? GY + Math.max(...kids(c.id).map(deep)) : 0);
      const n = sib(t.id);
      const w = Math.max(380, roots.reduce((s, c) => s + wide(c), 0) + GX * (roots.length - 1) + PAD * 2);
      const h = HEAD + Math.max(...roots.map(deep)) + (n ? 46 + 32 * n : mine.some((c) => c.subs) ? 34 : PAD);
      items.push({
        w,
        h,
        put: (x, y) => {
          const r: Region = { t: t.id, x, y, w, h };
          regs.push(r);
          const place = (c: MapChat, cx: number, cy: number, root: boolean) => {
            const cw = wide(c);
            node(c, cx + (cw - W) / 2, cy, root, r);
            let kx = cx;
            for (const k of kids(c.id)) {
              place(k, kx, cy + nodeH(c) + GY, false);
              kx += wide(k) + GX;
            }
          };
          const tw = roots.reduce((s, c) => s + wide(c), 0) + GX * (roots.length - 1);
          let rx = x + (w - tw) / 2;
          for (const c of roots) {
            place(c, rx, y + HEAD, true);
            rx += wide(c) + GX;
          }
        },
      });
    }
    // A suggested task sits with the task regions, after the shared chats, waiting for one click to start.
    const sugg: Item[] = [];
    for (const s of input.suggested.filter((s) => s.project === input.view)) {
      sugg.push({
        w: SUGGEST_W,
        h: SUGGEST_H,
        mid: true,
        put: (x, y) => {
          const o: Box = (pos['sug:' + s.id] = { x, y, w: SUGGEST_W, h: SUGGEST_H, root: true, suggest: true });
          o.reg = o;
        },
      });
    }
    const lone = cs.filter((c) => !c.task);
    const ports = [...new Set(ps.flatMap((p) => [p.from, p.to]).filter((e) => e.startsWith('port:')))];
    const col: { h: number; put: (x: number, y: number) => void }[] = [
      ...lone.map((c) => ({
        h: nodeH(c),
        put: (x: number, y: number) => {
          const o = node(c, x, y, true);
          o.reg = o;
        },
      })),
      ...ports.map((k) => ({
        h: PORT_H,
        put: (x: number, y: number) => {
          const o: Box = (pos[k] = { x, y, w: W, h: PORT_H, root: true, port: true });
          o.reg = o;
        },
      })),
    ];
    if (col.length)
      items.push({
        w: W,
        h: col.reduce((s, i) => s + i.h, 0) + 44 * (col.length - 1),
        mid: true,
        put: (x, y) => {
          for (const i of col) {
            i.put(x, y);
            y += i.h + 44;
          }
        },
      });
    items.push(...sugg);
  }
  const gx = input.view === 'all' ? 250 : 72;
  const gy = input.view === 'all' ? 70 : 40;
  let y = 0;
  for (let i = 0; i < items.length; i += cols) {
    const row = items.slice(i, i + cols);
    const rh = Math.max(...row.map((r) => r.h));
    let x = 0;
    for (const r of row) {
      r.put(x, r.mid && row.length > 1 ? y + (rh - r.h) / 2 : y);
      x += r.w + gx;
    }
    y += rh + gy;
  }
  // Lines go around task regions and suggested-task cards.
  const rs = route(pos, [...regs, ...Object.values(pos).filter((b) => b.suggest)], ps, chat);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const r of [...Object.values(pos), ...regs]) {
    xs.push(r.x, r.x + r.w);
    ys.push(r.y, r.y + r.h);
  }
  for (const r of rs) {
    for (const p of r.pts) {
      xs.push(p[0]);
      ys.push(p[1]);
    }
    xs.push(r.px - 100, r.px + 100);
    ys.push(r.py - 14, r.py + 14);
  }
  if (!xs.length) {
    xs.push(0, 400);
    ys.push(0, 200);
  }
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return { pos, regs, rs, x0, y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0, n: items.length };
}

export function route<M extends MapMsg>(
  pos: Record<string, Box>,
  regs: Box[], // obstacles: lines between other boxes go around these
  ps: MapPair<M>[],
  chat: (id: string) => MapChat | undefined,
): Route<M>[] {
  const out: Route<M>[] = [];
  const trunk: Record<string, number> = {};
  const lev: Record<string, number> = {};
  let g = 0;
  const cx = (n: Box) => n.x + n.w / 2;
  const bot = (n: Box) => n.y + n.h;
  const pc: { p: MapPair<M>; P: Box; K: Box; pid: string; down: boolean }[] = [];
  const rest: { p: MapPair<M>; a: Box; b: Box; ca?: MapChat; cb?: MapChat }[] = [];
  for (const p of ps) {
    const a = pos[p.from];
    const b = pos[p.to];
    if (!a || !b) continue;
    const ca = chat(p.from);
    const cb = chat(p.to);
    if (ca && cb && (ca.parent === cb.id || cb.parent === ca.id)) {
      const down = cb.parent === ca.id;
      pc.push({ p, P: down ? a : b, K: down ? b : a, pid: down ? ca.id : cb.id, down });
    } else rest.push({ p, a, b, ca, cb });
  }
  pc.sort((x, y) => Math.abs(cx(x.K) - cx(x.P)) - Math.abs(cx(y.K) - cx(y.P)));
  for (const { p, P, K, pid, down } of pc) {
    const d = cx(K) - cx(P);
    const s = Math.abs(d) < 4 ? 0 : Math.sign(d);
    const k = (trunk[pid + s] = (trunk[pid + s] ?? -1) + 1);
    const o = 8 + 7 * k;
    const m = bot(P) + 38 - o;
    const side = trunk[pid + 1] != null ? -10 : 10;
    const pts: Pt[] = s
      ? [
          [cx(P) + s * o, bot(P)],
          [cx(P) + s * o, m],
          [cx(K) + s * 10, m],
          [cx(K) + s * 10, K.y],
        ]
      : [
          [cx(P) + side, bot(P)],
          [cx(K) + side, K.y],
        ];
    out.push({ p, pts: down ? pts : pts.reverse(), px: cx(K), py: K.y - 20, ar: down ? '↓' : '↑' });
  }
  for (const { p, a, b, ca, cb } of rest) {
    const right = cx(b) > cx(a);
    if (ca && cb && ca.task && ca.task === cb.task && ca.parent && ca.parent === cb.parent) {
      const k = (lev[ca.task] = (lev[ca.task] ?? -1) + 1);
      const y = Math.max(bot(a), bot(b)) + 46 + 32 * k;
      out.push({
        p,
        pts: [
          [cx(a) + 64, bot(a)],
          [cx(a) + 64, y],
          [cx(b) + 64, y],
          [cx(b) + 64, bot(b)],
        ],
        px: (cx(a) + cx(b)) / 2 + 64,
        py: y,
        ar: right ? '→' : '←',
      });
      continue;
    }
    const ra = a.reg!;
    const rb = b.reg!;
    const off = (g++ % 4) * 10;
    if (a.proj && Math.abs(cx(a) - cx(b)) < 4) {
      const dn = b.y > a.y;
      const x = cx(a) + off;
      const pts: Pt[] = dn
        ? [
            [x, bot(a)],
            [x, b.y],
          ]
        : [
            [x, a.y],
            [x, bot(b)],
          ];
      out.push({ p, pts, px: x, py: (pts[0]![1] + pts[1]![1]) / 2, ar: dn ? '↓' : '↑' });
      continue;
    }
    const exit = (n: Box, gx: number): Pt[] =>
      n.root
        ? [
            [gx > cx(n) ? n.x + n.w : n.x, n.y + n.h / 2 + off],
            [gx, n.y + n.h / 2 + off],
          ]
        : [
            [cx(n) + (gx > cx(n) ? 84 : -84), bot(n)],
            [cx(n) + (gx > cx(n) ? 84 : -84), n.reg!.y + n.reg!.h - 12],
            [gx, n.reg!.y + n.reg!.h - 12],
          ];
    const L = ra.x + ra.w <= rb.x;
    const R = rb.x + rb.w <= ra.x;
    let pts: Pt[] | undefined;
    if (L || R) {
      const lo = L ? ra.x + ra.w : rb.x + rb.w;
      const hi = L ? rb.x : ra.x;
      const near = regs.filter((r) => r !== ra && r !== rb);
      const free = (q: Pt[]) =>
        near.every((r) =>
          q.every(
            (v, i) =>
              !i ||
              Math.max(v[0], q[i - 1]![0]) < r.x - 8 ||
              Math.min(v[0], q[i - 1]![0]) > r.x + r.w + 8 ||
              Math.max(v[1], q[i - 1]![1]) < r.y - 8 ||
              Math.min(v[1], q[i - 1]![1]) > r.y + r.h + 8,
          ),
        );
      const via = (gx: number) => [...exit(a, gx), ...exit(b, gx).reverse()];
      pts = [(lo + hi) / 2 + off - 10, hi - 40 - off, lo + 26 + off].map(via).find(free);
      if (!pts) {
        const yb = Math.max(ra.y + ra.h, rb.y + rb.h, ...near.map((r) => r.y + r.h)) + 24 + off;
        const ga = L ? ra.x + ra.w + 26 + off : ra.x - 26 - off;
        const gb = L ? rb.x - 26 - off : rb.x + rb.w + 26 + off;
        pts = [...exit(a, ga), [ga, yb], [gb, yb], ...exit(b, gb).reverse()];
      }
    } else {
      const gx = Math.max(ra.x + ra.w, rb.x + rb.w) + 26 + off;
      pts = [...exit(a, gx), ...exit(b, gx).reverse()];
    }
    let best = -1;
    let px = 0;
    let py = 0;
    for (let i = 1; i < pts.length; i++) {
      const w = Math.abs(pts[i]![0] - pts[i - 1]![0]);
      const l = w + Math.abs(pts[i]![1] - pts[i - 1]![1]) + (w > 200 ? 1e4 : 0);
      if (l > best) {
        best = l;
        px = (pts[i]![0] + pts[i - 1]![0]) / 2;
        py = (pts[i]![1] + pts[i - 1]![1]) / 2;
      }
    }
    out.push({ p, pts, px, py, ar: right ? '→' : '←' });
  }
  return out;
}

// An SVG path through the points with rounded corners.
export function round(input: Pt[], r = 8): string {
  const pts = input.filter((p, i) => !i || Math.hypot(p[0] - input[i - 1]![0], p[1] - input[i - 1]![1]) > 0.5);
  let d = `M${pts[0]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    const u = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const v = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const q = Math.min(r, u / 2, v / 2);
    d += `L${b[0] + ((a[0] - b[0]) * q) / u} ${b[1] + ((a[1] - b[1]) * q) / u}Q${b} ${b[0] + ((c[0] - b[0]) * q) / v} ${b[1] + ((c[1] - b[1]) * q) / v}`;
  }
  return d + `L${pts[pts.length - 1]}`;
}

// Lines from each master down to the chats it manages.
export function bossLines(L: Layout, input: MapInput): string[] {
  const out: string[] = [];
  for (const c of input.chats) {
    const n = L.pos[c.id];
    const b = c.parent ? L.pos[c.parent] : undefined;
    if (!n || !b || b.proj || b.port) continue;
    const x = b.x + W / 2;
    const y = b.y + b.h;
    const X = n.x + W / 2;
    out.push(
      round(
        Math.abs(X - x) < 2
          ? [
              [x, y],
              [X, n.y],
            ]
          : [
              [x, y],
              [x, y + 38],
              [X, y + 38],
              [X, n.y],
            ],
      ),
    );
  }
  return out;
}

export interface Area {
  width: number;
  height: number;
}

const fitOf = (l: Layout, box: Area) => Math.min((box.width - 48) / l.w, (box.height - 76) / l.h);

// Try one to four columns and keep the one that fits the area best.
export function chooseLayout<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], box: Area): Layout<M> {
  let L = build(input, 1, ps);
  for (let i = 2; i <= Math.min(4, L.n); i++) {
    const t = build(input, i, ps);
    if (Math.min(1, fitOf(t, box)) > Math.min(1, fitOf(L, box)) + 0.001) L = t;
  }
  return L;
}

// Scale and offset that fit the map in the area; a selected box stays in view when it does not fit.
export function fitTransform(L: Layout, box: Area, sel?: Box): { scale: number; tx: number; ty: number } {
  const scale = Math.max(0.74, Math.min(1, (box.width - 48) / L.w, (box.height - 76) / L.h));
  const w = L.w * scale;
  const h = L.h * scale;
  const hold = (v: number, size: number, room: number) => Math.max(room - size - 16, Math.min(16, v));
  let tx =
    w > box.width - 32 ? hold(sel ? box.width / 2 - (sel.x + sel.w / 2 - L.x0) * scale : 16, w, box.width) : (box.width - w) / 2;
  let ty =
    h > box.height - 60
      ? hold(sel ? box.height / 2 - (sel.y + sel.h / 2 - L.y0) * scale : 16, h, box.height - 36)
      : Math.max(16, (box.height - 36 - h) / 2);
  tx -= L.x0 * scale;
  ty -= L.y0 * scale;
  return { scale, tx, ty };
}
