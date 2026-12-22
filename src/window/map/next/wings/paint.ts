// Draws the map as it stands now (layout.ts), as one looks at it (camera.ts). Sizes are given for the map; no word gets smaller
// on the screen than --m-type-least. Colour says who it is; yellow only: waits for him; red only: failed.
import { signOf } from '../../../calm/parts';
import { farKey } from './beyond';
import { foundPlace } from '../../../model';
import { BUNCH, OLDER, ground, howMany, type Bunch } from '../hands/places';
import { bend, reading } from './calm';
import { closed, ends, farOut, isCut, isLoose, isSeen, seat, stands } from './edge';
import { HALVES, MIN, NAMES, WINGS, calm, clamp, countOf, isLive, isSilent, lerp, one, level, mix, smooth, wide, type Agent, type Chat, type Colour, type Far, type Model, type Msg, type Saying, type Talk } from './model';
import { agentCurve, at, elsewhere, half, inLine, leadCurves, lineY, part, talkCurves, tripCurves, winged, type Curve } from './paths';
import { nameOf, wordOf, wordsHigh } from './names';
import { clean, font, grown, width, widthAt, wrap, wrapAt } from './text';
import { foldedWords } from './layout';
import { calls, cap, doing, isLarge, lastOf, lasted, latest, leadOf, overWords, plural, saying, short, since, when, why } from './world';

export type Palette = Record<Colour, string> & { dark: boolean };
type Align = 'left' | 'right' | 'center';

export function paint(m: Model, g: CanvasRenderingContext2D, C: Palette, sharp: number, dragged: boolean): void {
  const { k } = m;
  const X = (x: number) => x * k + m.tx;
  const Y = (y: number) => y * k + m.ty;
  const px = (v: number) => (m.still > 8 ? Math.round(v * sharp) / sharp : v);
  const least = one(m, 'type-least');
  const [words, small] = [one(m, 'type-words'), one(m, 'type-small')];
  const inkLead = one(m, C.dark ? 'ink-lead' : 'ink-lead-light');
  const ink = m.v[C.dark ? 'ink-agent' : 'ink-agent-light'];
  const Z = m.Z;
  const H = half(m);
  const vendor = (c: Pick<Chat, 'vendor'>) => (C as unknown as Record<string, string>)[c.vendor ?? ''] ?? C.ink2;
  let onTop = false; // what he holds is painted: above all others, and nothing of it is dimmed
  const lit = (...ids: string[]) => (!onTop && m.joined && !ids.some((i) => m.joined!.has(i) || calls(m.byId.get(i))) ? one(m, 'dim') : 1);
  const inHand = (a: string, b: string) => m.hand.has(a) && m.hand.has(b);
  const both = (a: string, b: string) => (inHand(a, b) ? 1 : Math.min(lit(a), lit(b)));
  const isOn = (id: string) => id === m.hov || id === m.sel;
  const speed = (rate: number) => (m.alive ? 1 - Math.exp(-m.dt * rate) : 1);
  const near = m.byName ? 0 : smooth(11.2, 11.9, grown(m, words) * k); // 0: so far away that only names can be read
  m.near = near;
  m.hits = [];
  m.gone = [];
  let gone = false; // what is painted now belongs to a card outside: nobody presses it there, but the keyboard finds it
  const hit = (id: string, x: number, y: number, w: number, h: number) => (gone ? m.gone : m.hits).push([id, x, y, w, h]);

  /* ---------- the edge of the window (edge.ts) ---------- */

  ends(m);
  const you = seat(m);
  const loose = isLoose(m);
  const sides = m.auto && isCut(m);
  let whole = true; // words that belong together stand there all, or none of them does. In px of the map
  const unit = (y0?: number, y1 = 0) => void (whole = y0 === undefined || !loose || stands(m, Y(y0), Y(y1), onCard));
  // y: of the window. x0, x1: at the sides only where the app shows it so; by hand he sees that a word goes on.
  const shown = (y: number, z: number) => whole && (!loose || stands(m, y - z * 0.75, y, onCard));
  const beside = (x0: number, long: number) => sides && (x0 < 4 || x0 + long > m.VW - 4);

  /* ---------- tools ---------- */

  // The sentence at the top left has its own ground. Words that would be half behind it are left out; cards go under it.
  let onCard = false;
  const behind = (x0: number, y0: number, y1: number) => !onCard && x0 < m.top.right + 12 && y0 < m.top.bottom + 6 && y1 > 0;
  function text(s: string | undefined, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number): void {
    if (alpha <= 0.01 || !s) return;
    let z = grown(m, size) * k;
    if (z < least && k > 0.5) z = least;
    if (!shown(Y(y), z)) return;
    g.globalAlpha = Math.min(1, alpha);
    g.font = font(z, weight);
    g.fillStyle = colour;
    g.textAlign = align;
    const long = align === 'left' && !sides ? 0 : widthAt(m, s, z, weight);
    if (beside(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), long)) return;
    if (behind(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), Y(y) - z, Y(y))) return;
    g.fillText(s, px(X(x)), px(Y(y)));
  }
  function trace(l: readonly Curve[]): void {
    l.forEach((s, i) => {
      if (!i) g.moveTo(X(s[0]), Y(s[1]));
      g.bezierCurveTo(X(s[2]), Y(s[3]), X(s[4]), Y(s[5]), X(s[6]), Y(s[7]));
    });
  }
  function stroke(l: readonly Curve[]): void {
    g.beginPath();
    trace(l);
    g.stroke();
  }
  function clear(x: number, y: number, w: number, h: number): void {
    if (near < 0.5) return;
    g.globalAlpha = 1;
    g.fillStyle = C.ground;
    g.fillRect(X(x - 4), Y(y), (w + 8) * k, h * k);
  }
  function box(x: number, y: number, w: number, h: number, r: number): void {
    g.beginPath();
    g.roundRect(X(x), Y(y), w * k, h * k, r * k);
  }
  function lift(on: boolean, s = k, held = false): void {
    g.shadowColor = on && s > 0.4 ? C[held ? 'held-lift' : 'lift'] : 'transparent';
    g.shadowBlur = on ? (held ? 44 : 26) * s * sharp : 0;
    g.shadowOffsetY = on ? (held ? 16 : 8) * s * sharp : 0;
  }
  function dot(x: number, y: number, r: number, colour: string, alpha: number): void {
    g.globalAlpha = alpha;
    g.fillStyle = colour;
    g.beginPath();
    g.arc(X(x), Y(y), r, 0, 7);
    g.fill();
  }
  function tick(x: number, y: number, s: number, colour: string, alpha: number): void {
    g.globalAlpha = alpha;
    g.strokeStyle = colour;
    g.lineWidth = 1.65 * k;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(X(x - 3.6 * s), Y(y + 0.2 * s));
    g.lineTo(X(x - 0.9 * s), Y(y + 3 * s));
    g.lineTo(X(x + 4.2 * s), Y(y - 3.6 * s));
    g.stroke();
  }
  function sign(c: Pick<Chat, 'vendor'>, x: number, y: number, r: number, alpha: number): void {
    const { d, line } = signOf(c.vendor);
    g.save();
    g.globalAlpha = alpha;
    g.strokeStyle = g.fillStyle = vendor(c);
    g.translate(X(x), Y(y));
    g.scale(r * k, r * k);
    g.lineWidth = line;
    const p = new Path2D(d);
    if (line) g.stroke(p);
    else g.fill(p);
    g.restore();
  }

  /* ---------- 1. who leads whom: calm and lasting ---------- */

  function leads(): void {
    // One stroke for all that share a trunk, so that it is not darker than its branches.
    const sets = new Map<string, { alpha: number; ways: Curve[][] }>();
    const own: { alpha: number; way: Curve[]; failed: boolean }[] = []; // to one that failed, or whose account is used up: behind the fork
    for (const c of m.chats) {
      if ((!c.parent && !c.his) || m.loud.has(c.id)) continue; // a talk now is the line itself
      const from = c.parent?.id ?? 'you';
      const way = leadCurves(m, c);
      // It goes with his place, and with a card that is not drawn where the line would begin or end in sight.
      const [[sx, sy], [ex, ey]] = [way[0]!, way.at(-1)!.slice(6) as [number, number]];
      const there = (!c.parent && you?.on !== null) || isSeen(m, X(ex), Y(ey)) ? c.inside : 1;
      const alpha = c.vis * both(c.id, from) * Math.min(there, c.parent && isSeen(m, X(sx), Y(sy)) ? c.parent.inside : 1);
      const key = from + alpha.toFixed(2);
      if (!sets.has(key)) sets.set(key, { alpha, ways: [] });
      const failed = c.t.st.k === 'failed';
      if (failed || c.t.st.k === 'limit') {
        // From him the ways part at once; along a trunk its own part is the last bend. One line alone is all its own.
        const n = way.length === 1 || (!c.parent && !c.away && m.roots.length <= 3) ? 0 : !c.parent && !c.away ? Math.max(0, way.length - 2) : 1;
        own.push({ alpha, way: way.slice(n), failed });
        if (n) sets.get(key)!.ways.push(way.slice(0, n));
      } else sets.get(key)!.ways.push(way);
    }
    g.strokeStyle = C.ink;
    g.lineWidth = Math.max(1, one(m, 'line-lead') * k);
    for (const { alpha, ways } of [...sets.values()].sort((a, b) => a.alpha - b.alpha)) {
      g.globalAlpha = alpha * inkLead;
      g.beginPath();
      for (const w of ways) trace(w);
      g.stroke();
    }
    for (const { alpha, way, failed } of own) {
      g.globalAlpha = alpha * (failed ? 0.85 : 0.8);
      g.strokeStyle = failed ? C.failed : C.ink3;
      if (!failed) g.setLineDash([0.5, 6 * k]);
      stroke(way);
      g.setLineDash([]);
    }
  }

  /* ---------- 2. who works for whom: even at work, dotted when silent for long ---------- */

  const hidden = (a: Agent) => a.app < 0.02 || a.hp === undefined || (a.chat.open < 0.02 && !isLive(a)) || (a.chat.open > 0.98 && !calm(m, a.chat) && a.indent && a.hp < 2);
  function agentLine(a: Agent): void {
    if (hidden(a)) return;
    const [hot, quiet, live] = [isOn(a.id), isSilent(m, a), isLive(a)];
    const dots = calm(m, a.chat);
    const way = agentCurve(m, a);
    g.globalAlpha = (hot ? 1 : quiet ? ink[1]! : live ? (dots ? lerp(ink[0]! * 0.8, 0.9, (a.na ?? 0) * a.chat.open) : ink[0]!) : (dots ? 0.4 : ink[2]!) * a.w! * a.chat.open) * lit(a.id) * a.chat.inside;
    g.strokeStyle = a.st === 'failed' ? C.failed : live ? vendor(a.chat) : C.ink3;
    g.lineWidth = Math.max(0.8, (hot ? 2.2 : quiet ? one(m, 'line-agent', 1) : live ? one(m, 'line-agent') : one(m, 'line-agent', 2)) * k);
    if (quiet) g.setLineDash([0.5, 6 * k]);
    // Where the one that called it has left the wing, its line comes from the card.
    stroke([...(a.up?.listed && !dots && a.chat.open > 0.5 ? [agentCurve(m, a.up)] : []), a.app < 0.995 ? part(way, a.app * (2 - a.app)) : way]);
    if (quiet) g.setLineDash([]);
  }

  /* ---------- 3. who talks with whom: the loudest line. Its one head points to who got the last word ---------- */

  // Without a head when nobody knows who spoke last.
  function arrow(way: readonly Curve[], colour: string, alpha: number, wide: number, head: boolean): void {
    const w = Math.max(wide, 1.4 / k);
    if (!head) {
      g.globalAlpha = alpha;
      g.strokeStyle = colour;
      g.lineWidth = w * k;
      return stroke(way);
    }
    const e = way.at(-1)!;
    const [dx, dy] = [e[6] - e[4], e[7] - e[5]];
    const d = Math.hypot(dx, dy) || 1;
    const [ux, uy, q] = [dx / d, dy / d, Math.max(1, 0.8 / k)];
    const [long, high] = [(9 + w) * q, (3.6 + w * 0.62) * q];
    const cut = Math.min(long + 1.3, d * 2);
    const near = Math.min(cut, d * 0.6);
    g.globalAlpha = alpha;
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = w * k;
    g.lineCap = 'butt';
    stroke([...way.slice(0, -1), [e[0], e[1], e[2], e[3], e[4] - ux * near, e[5] - uy * near, e[6] - ux * cut, e[7] - uy * cut]]);
    g.lineCap = 'round';
    const [x, y] = [e[6] - ux * 1.5, e[7] - uy * 1.5];
    g.beginPath();
    g.moveTo(X(x), Y(y));
    g.lineTo(X(x - ux * long - uy * high), Y(y - uy * long + ux * high));
    g.lineTo(X(x - ux * long + uy * high), Y(y - uy * long - ux * high));
    g.closePath();
    g.fill();
  }
  // The old words go, then the new come.
  function turn(id: string, next: Omit<Saying, 'a'>): Saying {
    let o = m.sayings.get(id);
    if (!o || !m.alive) m.sayings.set(id, (o = { ...next, a: 1 }));
    else if (o.key !== next.key) {
      m.moving = true;
      const a = o.a - m.dt * 8;
      m.sayings.set(id, (o = a > 0 ? { ...o, a } : { ...next, a: 0 }));
    } else {
      if (o.a < 1) m.moving = true;
      m.sayings.set(id, (o = { ...next, a: Math.min(1, o.a + m.dt * 4.2) }));
    }
    return o;
  }
  const none = (key: string, line = ''): Omit<Saying, 'a'> => ({ key, msg: null, lines: line ? [line] : [], size: small, weight: 400, large: false, lh: 0 });

  // The room of the chats with all that is around them, of what two say below each other, and of words between two that stand apart.
  const full = m.chats.map((c): [number, number, number, number] => [c.x - c.ext.L, c.y - c.U, c.x + c.ext.R, c.y + c.D]);
  for (const { a, b } of m.talks.values()) if (inLine(m, a, b)) full.push([a.x - H, Math.min(a.y, b.y), a.x + H, Math.max(a.y, b.y)]);
  // What he placed moves for no word: words on a line go while it lies on them, or nearer than 8.
  const placed = m.places.size ? m.chats.filter(elsewhere).flatMap((c) => ground(m, c).map((b) => [c.x + b[0] - 8, c.y + b[1] - 8, c.x + b[2] + 8, c.y + b[3] + 8, c] as const)) : [];
  const covered = (x: number, y: number, w: number, h: number, own?: Chat) => placed.some(([a, b, c, d, q]) => q !== own && x < c && x + w > a && y < d && y + h > b);
  function talkLine(t: Talk): void {
    const last = latest(t);
    const { now } = t;
    const alpha = (inHand(t.a.id, t.b.id) ? 1 : lit(t.key)) * Math.min(t.a.vis, t.b.vis);
    const hot = isOn(t.key);
    const lead = leadOf(t);
    // While the last word is on its way the line still shows the one before.
    const shown = !t.owed && last?.sent !== undefined && m.clock - last.sent < 950 ? (t.list.at(-2) ?? last) : last;
    const [a, b] = shown ? [shown.from, shown.to] : [t.a, t.b];
    const all = talkCurves(m, a, b);
    // On the part that several talks share only the newest is drawn.
    const newer = lead && [...m.talks.values()].some((q) => q !== t && q.now && leadOf(q) === lead && q.last > t.last);
    const way = newer && all.length > 1 && !(t.a === lead ? t.b : t.a).away ? (a === lead ? all.slice(1) : all.slice(0, -1)) : all;
    // Among many chats an old talk between two that stand apart shows when one points at it, or at one of the two.
    const bent = !lead && (way.length > 1 || Math.abs(way[0]![0] - way[0]![2]) > 1);
    if (bent && !now && !hot && m.chats.length > one(m, 'many') && ![t.a.id, t.b.id].some(isOn)) return;
    if (now || hot || !lead) arrow(way, now && shown ? vendor(a) : C.ink, alpha * (now || hot ? 1 : inkLead), (now ? one(m, 'line-talk') + Math.min(2.2, t.count * 0.06) : one(m, 'line-talk', 1)) * (hot ? 1.25 : 1), !!shown);
    if (!lead) {
      const p = at(way[0]!, 0.5);
      hit(t.key, p[0] - 12, p[1] - 24, 24, 48);
    }
  }
  // The words stand on the ground: a line that comes by from elsewhere stops at them.
  function talk(t: Talk): void {
    const last = latest(t);
    if (!last) return;
    const { now } = t;
    const alpha = lit(t.key) * Math.min(t.a.vis, t.b.vis);
    const lead = leadOf(t);
    const large = isLarge(m, t, last);
    const put = (o: Saying, x: number, y: number) => {
      if (o.lines.length) clear(x, y - o.size, Math.max(...o.lines.map((l) => width(m, l, o.size, o.weight))), (o.lines.length - 1) * o.lh + o.size * 1.25);
      o.lines.forEach((l, i) => text(l, x, y + i * o.lh, o.size, o.weight, o.large || (now && o.msg === last) ? C.ink : C.ink2, 'left', alpha * near * o.a));
    };
    const moved = t.a.away || t.b.away;
    if (lead && !(t.a === lead ? t.b : t.a).away) return onSpine(t, lead, last, large, alpha, put);

    const way = talkCurves(m, t.a, t.b);
    const s = way[0]!;
    if (way.length > 1 || (moved && Math.abs(s[0] - s[6]) > 1)) return onWay(t, way, last, alpha);
    if (way.length > 1 || Math.abs(s[0] - s[6]) > 1 || Math.abs(s[2] - s[0]) > 1) {
      const p = at(s, 0.5);
      const right = p[0] >= t.a.x - H;
      const lines = wrap(m, last.text, words, now ? 500 : 400, 200, 3);
      if (t.owed) lines.push(cap(since(m, t, t.owed)));
      const y = p[1] - (lines.length * 20 - 8) / 2 + 8;
        if (!now && m.chats.length > one(m, 'many') && ![t.a.id, t.b.id, t.key].some(isOn)) return;
      // Only where nothing else stands.
      const x0 = p[0] + (right ? 16 : -216);
      const [y0, y1] = [y - 20, y + lines.length * 20 * Z];
      if (X(x0) < 8 || X(x0 + 200) > m.VW - 8 || covered(x0, y0, 200, y1 - y0) || full.some(([a, b, c, d]) => x0 < c && x0 + 200 > a && y0 < d && y1 > b)) return;
      full.push([x0, y0, x0 + 200, y1]);
      clear(x0, y0 + 5, 200, y1 - y0 - 10);
      const word = (i: number) => !t.owed || i < lines.length - 1; // the last line says how long it waits
      lines.forEach((l, i) => text(l, p[0] + (right ? 16 : -16), y + i * 20 * Z, word(i) ? words : small, now && word(i) ? 500 : 400, !word(i) ? C.ink3 : now ? C.ink : C.ink2, right ? 'left' : 'right', alpha * near));
      hit(t.key, p[0] - (right ? 10 : 210), p[1] - 22, 220, 48);
      return;
    }
    // Below each other: the last words of each stand on his own side of the open line. After some quiet minutes it is closed.
    const [x, top, bottom] = [s[0] + 25, Math.min(s[1], s[7]), Math.max(s[1], s[7])];
    const [upper, lower] = t.a.y < t.b.y ? [t.a, t.b] : [t.b, t.a];
    const room = 2 * H - 81;
    const all = plural(t.count, 'message');
    let [from, to] = [top + 14 * Z, bottom - 14 * Z];
    for (const [c, id] of [[upper, 'up'], [lower, 'dn']] as const) {
      const msg = now ? lastOf(t, c) : null;
      const o = turn(`${t.key}:${id}`, msg ? saying(m, msg, room, large && msg === last, msg === last) : none(''));
      if (!o.msg) continue;
      const n = o.lines.length;
      const y = c === upper ? top + (20 + o.size) * Z : bottom - 40 * Z - (n - 1) * o.lh;
      const under = y + (n - 1) * o.lh + 20 * Z;
      put(o, x, y);
      const said = cap(since(m, t, o.msg));
      clear(x, under - 13, width(m, said, small), 17);
      text(said, x, under, small, 400, C.ink3, 'left', alpha * near * o.a);
      if (c === upper) from = under;
      else to = y - o.size * Z;
    }
    const middle = turn(`${t.key}:all`, now ? (to - from > 40 * Z ? none('open', all) : none('')) : saying(m, last, room, large, false));
    if (!middle.msg) middle.lines.forEach((l) => text(l, x, (from + to) / 2 + 6 * Z, small, 400, C.ink3, 'left', alpha * near * middle.a));
    else {
      const h = (middle.lines.length - 1) * middle.lh;
      const y = (top + bottom) / 2 - (h + 20 * Z - middle.size * 0.7) / 2;
      put(middle, x, y);
      text(`${all}, the last at ${when(m, last.at)}`, x, y + h + 20 * Z, small, 400, C.ink3, 'left', alpha * near * middle.a);
    }
    hit(t.key, s[0] - 14, top + 4, 2 * H - 20, bottom - top - 8);
  }
  // On a line that goes around something: beside its longest part where nothing else stands, else nowhere.
  function onWay(t: Talk, way: readonly Curve[], last: Msg, alpha: number): void {
    if (!t.now && m.chats.length > one(m, 'many') && ![t.a.id, t.b.id, t.key].some(isOn)) return;
    const lines = wrap(m, last.text, words, t.now ? 500 : 400, 200, 3);
    const under = `${short(last.from)}, ${since(m, t, last)}`;
    const w = Math.max(width(m, under, small), ...lines.map((l) => width(m, l, words, t.now ? 500 : 400)));
    const h = (lines.length * 20 + 18) * Z;
    const spots = [...way].sort((p, q) => Math.hypot(q[6] - q[0], q[7] - q[1]) - Math.hypot(p[6] - p[0], p[7] - p[1])).flatMap((s): [number, number][] => {
      const [x, y] = at(s, 0.5);
      if (Math.abs(s[7] - s[1]) > h) return [[x + 16, y - h / 2], [x - 16 - w, y - h / 2]];
      return Math.abs(s[6] - s[0]) > w + 24 ? [[x - w / 2, y - 12 - h], [x - w / 2, y + 12]] : [];
    });
    const spot = spots.find(([x, y]) => free(x, y, w, h));
    if (!spot) return;
    const [x, y] = spot;
    full.push([x, y, x + w, y + h]);
    clear(x, y, w, h);
    lines.forEach((l, i) => text(l, x, y + (15 + i * 20) * Z, words, t.now ? 500 : 400, t.now ? C.ink : C.ink2, 'left', alpha * near));
    text(under, x, y + h - 4, small, 400, C.ink3, 'left', alpha * near);
    hit(t.key, x, y, w, h);
  }
  const free = (x: number, y: number, w: number, h: number) => X(x) >= 8 && X(x + w) <= m.VW - 8 && !covered(x, y, w, h) && !full.some(([a, b, c, d]) => x < c && x + w > a && y < d && y + h > b);
  // With the chat that leads it: the words stand on the spine, outside the wing, those of the last one only. What the lead said
  // stands above the line, the answer below it where nothing else stands.
  function onSpine(t: Talk, p: Chat, last: Msg, large: boolean, alpha: number, put: (o: Saying, x: number, y: number) => void): void {
    const c = p === t.a ? t.b : t.a;
    const own = p.led;
    for (const q of m.talks.values()) if (q !== t && leadOf(q) === p && !(p === q.a ? q.b : q.a).away && q.list.length && (!!q.owed === !!t.owed ? q.last > t.last || (q.last === t.last && q.key > t.key) : !!q.owed)) return;
    const wing = winged(m, p, 'R');
    const x = Math.max(p.x + H + 26, p.x + p.bow.R + 14);
    const end = Math.min(...own.map((q) => q.x - H - (own.length === 1 && Math.abs(q.y - p.y) < 1 ? 0 : wide(m, 'fork')))); // before the first line bends off
    const w = Math.min(330, end - x - 14);
    if (w < 130) return;
    // Folded, how many work for a chat stands there first: for this one, and for the next one above it.
    const count = (q: Chat) => (q.open < 0.98 ? foldedWords(m, q).length : 0);
    const under = (q: Chat) => q.y + q.foldH + 20 + count(q) * 18 * Z;
    const low = Math.max(lineY(p) + 22 * Z, count(p) ? under(p) + 4 : -Infinity);
    const next = Math.max(...m.chats.filter((q) => q.y < p.y && Math.abs(q.x - p.x) < H && count(q)).map(under));
    const say = (msg: Msg | null, above: boolean) => {
      if (!msg?.text) return;
      const o = turn(`${p.id}:${above ? 'up' : 'dn'}`, saying(m, msg, w, large && msg === last, t.now && msg === last));
      const said = o.msg!;
      const n = o.lines.length;
      const y = above ? lineY(p) - 16 * Z - (n - 1) * o.lh : low + 22 * Z + o.size * 0.2;
      const yt = above ? y - o.lh - (o.size > words ? 1 : 0) : low;
      if (above && yt - 13 * Z < next - 18 * Z) return;
      const who = said.from === p ? `to ${short(said.to, p)}` : `from ${short(said.from, p)}`;
      const whole = `${who}, ${since(m, t, said)}`;
      const newer = t.now && said === last;
      const title = width(m, whole, small, 500) <= w ? whole : wrap(m, who, small, 500, w, 1)[0]!;
      if (covered(x, yt - 13, Math.max(width(m, title, small, 500), ...o.lines.map((l) => width(m, l, o.size, o.weight))), y + (n - 1) * o.lh + 19 - yt, p)) return;
      put(o, x, y);
      clear(x, yt - 13, width(m, title, small, 500), 17);
      text(title, x, yt, small, newer ? 500 : 400, newer ? vendor(said.from) : C.ink3, 'left', alpha * near * o.a);
      full.push([x, yt - 13, x + w, y + (n - 1) * o.lh + 6]);
      hit(t.key, x, y - o.lh - 14, w, n * o.lh + 26);
    };
    if (wing) return say(last, true);
    say(lastOf(t, p), true);
    say(lastOf(t, c), false);
  }

  // With a chat of another project: the same line with the last word on it, and that chat as a small quiet card at its end.
  function beyond(f: Far): void {
    const { here: c, now, lines } = f;
    const [key, d] = [farKey(f), f.below ? 1 : -1];
    const alpha = lit(key) * c.vis * c.inside * (farOut(m, f) ? 0 : 1);
    const [x, y0] = [c.x - H + 34, c.y + (d * c.h!) / 2];
    const y1 = y0 + d * f.long;
    const [from, to] = f.mine === false ? [y1, y0] : [y0, y1];
    const hot = isOn(key);
    arrow([[x, from, x, lerp(from, to, 0.33), x, lerp(from, to, 0.67), x, to]], now && f.mine !== null ? vendor(f.mine ? c : f) : C.ink, alpha * (now || hot ? 1 : inkLead), (now ? one(m, 'line-talk') : one(m, 'line-talk', 1)) * (hot ? 1.25 : 1), f.mine !== null);
    const top = Math.min(y0, y1) + 31 * Z;
    lines.forEach((l, i) => text(l, x + 25, top + i * 20 * Z, words, now ? 500 : 400, now ? C.ink : C.ink2, 'left', alpha * near));
    text(f.count > 1 || !lines.length ? `${plural(f.count, 'message')}, the last at ${when(m, f.last)}` : when(m, f.last), x + 25, top + lines.length * 20 * Z, small, 400, C.ink3, 'left', alpha * near);
    hit(key, x - 14, Math.min(y0, y1) + 4, 2 * H - 20, f.long - 8);

    const [id, w, y] = [`beyond:${key}`, 2 * H - 40, f.below ? y1 : y1 - f.h];
    box(c.x - H, y, w, f.h, one(m, 'card-r'));
    g.globalAlpha = alpha;
    g.fillStyle = C.ground;
    g.fill();
    g.strokeStyle = isOn(id) ? vendor(f) : C.edge;
    g.lineWidth = 1;
    g.stroke();
    const L = c.x - H + one(m, 'card-pad');
    const room = w - 2 * one(m, 'card-pad');
    sign(f, L + 6.5, y + 22 * Z, 6.5, alpha * near);
    text(wrap(m, `In ${f.project}`, small, 400, room - 20, 1)[0], L + 20, y + 26.5 * Z, small, 400, C.ink2, 'left', alpha * near);
    text(wrap(m, f.name, words, 500, room, 1)[0], L, y + 47 * Z, words, 500, C.ink1, 'left', alpha * near);
    gone = c.inside < 0.5 || farOut(m, f);
    hit(id, c.x - H, y, w, f.h);
    gone = false;
  }

  /* ---------- 4. on its way: an order, words, a result ---------- */

  function trips(): void {
    m.trips = m.trips.filter((q) => m.clock - q.t0 < q.ms);
    for (const q of m.trips) {
      m.moving = true;
      const u = (m.clock - q.t0) / q.ms;
      const e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
      const way = tripCurves(m, q.path);
      const along = (v: number) => {
        const w = clamp(v) * way.length;
        const i = Math.min(way.length - 1, Math.floor(w));
        return at(way[i]!, w - i);
      };
      const colour = 'order' in q.path ? C.ink : vendor('result' in q.path ? q.path.result.chat : 'back' in q.path ? q.path.back : q.path.from);
      const N = 18;
      g.strokeStyle = colour;
      g.lineWidth = Math.max(1.8, 3.2 * k);
      for (let i = 0; i < N; i++) {
        const [a, b] = [along(e - 0.28 * (1 - i / N)), along(e - 0.28 * (1 - (i + 1) / N))];
        g.globalAlpha = ((i + 1) / N) ** 1.4;
        g.beginPath();
        g.moveTo(X(a[0]), Y(a[1]));
        g.lineTo(X(b[0]), Y(b[1]));
        g.stroke();
      }
      const head = along(e);
      dot(head[0], head[1], Math.max(2.4, 3.6 * k), C.dark ? C.ink : colour, 1);
    }
  }

  /* ---------- him, and what he asked for ---------- */

  function him(): void {
    const r = one(m, 'him-r');
    const { x, y } = you ?? m.him;
    const seen = !!you;
    gone = !seen;
    hit('you', x - r, y - r, 2 * r, 2 * r);
    const slid = !seen || !!you.on || m.hisY !== null;
    gone = slid;
    if (m.older.length) hit('older', x - 60, y + r + 10, 120, 24);
    gone = false;
    if (!seen) return;
    if (you.on) {
      // At the edge: nothing of the line goes on at his left, and he is joined to it where it comes from farther right.
      g.globalAlpha = 1;
      g.fillStyle = C.ground;
      g.fillRect(0, Y(y) - 4, X(x) + Math.max(r * k, 17), 8);
      const [x0] = leadCurves(m, you.on).at(-1)!;
      if (x0 > x + r) {
        g.strokeStyle = C.ink;
        g.lineWidth = Math.max(1, one(m, 'line-lead') * k);
        g.globalAlpha = inkLead * you.on.vis * both(you.on.id, 'you');
        stroke([[x, y, lerp(x, x0, 0.33), y, lerp(x, x0, 0.67), y, x0, y]]);
      }
    }
    dot(x, y, Math.max(r * k, 17), C.ink, lit('you'));
    if (isOn('you')) {
      g.strokeStyle = C.ink;
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(X(x), Y(y), Math.max(r * k, 17) + 4, 0, 7);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = C.ground;
    g.font = font(Math.max(least, 15 * k), 600);
    g.textAlign = 'center';
    g.fillText('You', X(x), Y(y) + Math.max(4.2, 5 * k));
    if (m.older.length && !slid) {
      text(plural(m.older.length, 'older chat'), x, y + r + OLDER, small, 400, isOn('older') ? C.ink : C.ink3, 'center', near * lit('older'));
    }
  }
  function orders(chats: readonly Chat[]): void {
    const r = one(m, 'him-r');
    for (const c of chats) {
      if (!c.order || !c.his || c.vis < 0.05) continue;
      const wing = winged(m, c, 'L');
      const w = Math.min(wing ? mix(m, 228, 290) : mix(m, 240, 330), c.x - (wing ? c.bow.L + 14 : H + 26) - m.him.x - r - (m.roots.length > 3 ? 58 : Math.abs(c.y - m.him.y) < 1 ? 40 : wide(m, 'fork') + 14));
      if (w < 100) continue;
      let x0 = (wing ? c.x - c.bow.L - 14 : c.x - H - 26) - w;
        const lines = wrap(m, c.order.text, words, 400, w, level(m, 'order'));
      const [alpha, y1, lh] = [c.vis * near * both(c.id, 'you'), lineY(c) - 14, 20 * Z];
      const long = Math.max(...lines.map((l) => width(m, l, words)), you?.on ? width(m, `You, ${when(m, c.order.at)}`, small) : 0);
      const top = y1 - lines.length * lh - 14;
      // Beside him at the edge, not under him. Has it no room there, then it goes.
      const from = you?.on === c ? you.x + (Math.max(r * k, 17) + 10) / k : x0;
      if (from > x0) {
        if (from + long > x0 + w) continue;
        x0 = from;
      }
      if (c.inside < 0.5 || (you?.on && X(x0) < 8)) continue;
      unit(top, y1);
      if (!whole) {
        unit();
        continue;
      }
      if (m.places.size || m.bunches.length) {
        if (!free(x0, top, long, lines.length * lh + 17)) continue;
        full.push([x0, top, x0 + long, top + lines.length * lh + 17]);
      }
      if (alpha > 0.5) clear(x0, top, long, lines.length * lh + 17);
      lines.forEach((l, i) => text(l, x0, y1 - (lines.length - 1 - i) * lh, words, 400, C.ink, 'left', alpha));
      text(`You, ${when(m, c.order.at)}`, x0, y1 - lines.length * lh - 1, small, 400, C.ink3, 'left', alpha);
      hit('you', x0, y1 - lines.length * lh - 14, w, lines.length * lh + 20);
      unit();
    }
  }

  /* ---------- what he put together: its name, and how many it is ---------- */

  function names(bunches: readonly Bunch[]): void {
    for (const b of bunches) {
      const id = BUNCH + b.id;
      const own = m.held?.own?.id === b.id ? m.held.own : null; // he took one of it: the name waits where it is
      const x = own?.x ?? Math.min(...b.chats.map((c) => c.x - H));
      const { y, h, w } = b.frame;
      const alpha = Math.max(...b.chats.map((c) => c.vis * c.inside)) * Math.max(...b.chats.map((c) => lit(c.id)));
      // While something is held the ground it can be put on is seen, also that of its own group as long as it stays in it.
      if (m.held && m.held.id !== id && m.held.into === b.id) {
        if (own) box(own.ground.x, own.ground.y, own.ground.w, own.ground.h, one(m, 'card-r'));
        else box(b.frame.x - 10, y, w + 20, h + 10, one(m, 'card-r'));
        g.globalAlpha = 1;
        g.strokeStyle = C.edge;
        g.lineWidth = 1;
        g.stroke();
      }
      if (m.naming?.id === b.id) continue;
      // Never smaller than a word one can read, and high enough for the hand: he moves the group by it. Far away nothing stands beside it.
      const size = Math.max(least + 1, grown(m, words) * k);
      const top = y + m.head;
      const others = m.chats.filter((c) => c.vis > 0.3 && !(own && m.hand.has(c.id)));
      const above = Math.max(-Infinity, ...others.filter((c) => c.x + H > x && c.x - H < x + 2 * H && c.y < top).map((c) => c.y + c.h! / 2));
      if ((top - above) * k < size + 5) continue; // no room for it above the card
      // From far it may be longer than the card is wide, up to what stands next to it at that height.
      const next = Math.min(b.frame.x + Math.max(w, 260 / k), ...others.filter((c) => c.x - H > x + H && c.y - c.h! / 2 < top && c.y + c.h! / 2 > top - 31 / k).map((c) => c.x - H - 10 / k));
      const s = wrapAt(m, b.name, size, 600, Math.floor((near < 0.5 ? next - x : 2 * H) * k), 1)[0]!;
      const [sx, sy] = [X(x), Y(top) - Math.max(5, 14 * k)];
      const long = widthAt(m, s, size, 600);
      if (!shown(sy, size) || beside(sx, long)) continue;
      const few = Math.max(least, grown(m, small) * k);
      const count = howMany(m, b);
      const ends = long + 12 + widthAt(m, count, few);
      const both = near > 0.5 && !!count && s === b.name && ends <= 2 * H * k;
      const all = both ? ends : long;
      if (alpha > 0.5) {
        g.globalAlpha = 1; // a line that comes by stops at it
        g.fillStyle = C.ground;
        g.fillRect(sx - 4, sy - size, all + 8, size + 4);
        g.fillStyle = C.ink;
        if (id === m.hov) g.fillRect(px(sx), px(sy) + 3, long, m.keyed ? 2 : 1);
      }
      g.globalAlpha = alpha;
      g.font = font(size, 600);
      g.fillStyle = C.ink;
      g.textAlign = 'left';
      g.fillText(s, px(sx), px(sy));
      if (both) {
        g.font = font(few);
        g.fillStyle = C.ink2;
        g.fillText(count, px(sx + long + 12), px(sy));
      }
      const high = Math.max(28 * k, 26);
      hit(id, x - 8 / k, top - high / k, (all + 16) / k, high / k);
    }
  }

  /* ---------- a chat ---------- */

  function card(c: Chat): void {
    onCard = true;
    cardOf(c);
    onCard = false;
  }
  function cardOf(c: Chat): void {
    const alpha = c.vis * lit(c.id) * c.inside;
    const { t } = c;
    const [cx, cy, cx1, cy1] = closed(m, c); // what is seen of it: at the edge it is closed
    const h = c.h!;
    const [x, y, asks] = [c.x - H, c.y - h / 2, c.asks !== null];
    const r = one(m, 'card-r');
    g.globalAlpha = alpha;
    g.fillStyle = C.card;
    box(cx, cy, cx1 - cx, cy1 - cy, r);
    lift(true, k, m.hand.has(c.id));
    g.fill();
    lift(false);
    if (asks) {
      g.fillStyle = C['waits-tint'];
      g.fill();
    }
    g.strokeStyle = asks ? C['waits-edge'] : t.st.k === 'failed' ? C.failed : m.picked.has(c.id) ? C.ink : isOn(c.id) || c.id === m.held?.id ? vendor(c) : C.edge;
    g.lineWidth = asks || m.picked.has(c.id) ? 1.6 : 1;
    g.stroke();
    if (gone) hit(c.id, x, y, 2 * H, h);
    else hit(c.id, cx, cy, cx1 - cx, cy1 - cy);
    if (m.byName) return named(c, alpha);
    if (near < 0.6) far(c, alpha * (1 - near / 0.6));
    const a = alpha * smooth(0.4, 1, near);
    if (a < 0.02) return;

    const said = t.say.join(' ');
    if (c.words !== said) {
      c.words = said;
      c.fresh = m.alive ? 0 : 1;
    }
    if (c.fresh < 1) {
      c.fresh = Math.min(1, c.fresh + m.dt * 3);
      m.moving = true;
    }
    const pad = one(m, 'card-pad');
    const [L, R] = [x + pad, x + 2 * H - pad];
    let yy = y + 33;
    g.save();
    box(cx, cy, cx1 - cx, cy1 - cy, r);
    g.clip();
    unit(yy - 11, yy);
    if (whole) sign(c, L + 6.5, yy - 4.5, 6.5, a);
    text(c.account, L + 20, yy, small, 500, vendor(c), 'left', a);
    // Where it runs when that is outside the app, and for whom it works.
    const by = c.parent ? short(c.parent, c) : c.by;
    const x1 = L + 28 + width(m, c.account, small, 500);
    // A long time does not lie on the account; the card says it below.
    const st = width(m, t.st.text, small, 600) > R - x1 ? wrap(m, t.st.short ?? t.st.text, small, 600, R - x1, 1)[0]! : t.st.text;
    const place = c.now.found || c.now.openElsewhere ? `in ${foundPlace(c.now as Parameters<typeof foundPlace>[0], 'your')}` : '';
    const beside = [place && by ? `${place}, for ${by}` : '', place, by ? `for ${by}` : ''].find((s) => s && width(m, s, small) <= R - width(m, st, small, 600) - 16 - x1);
    text(beside, x1, yy, small, 400, C.ink2, 'left', a);
    const loud = t.st.k === 'limit' || t.st.k === 'silent'; // it stands still, but nothing failed
    text(st, R, yy, small, asks || t.st.k === 'failed' || loud ? 600 : 400, asks ? C.waits : t.st.k === 'failed' ? C.failed : loud ? C.ink : C.ink3, 'right', a);
    yy += 6;
    unit(yy + 10 * Z, yy + t.name.length * 24 * Z);
    for (const s of t.name) text(s, L, (yy += 24 * Z), one(m, 'type-name'), 600, C.ink, 'left', a);
    unit();
    for (const s of c.shut?.about ?? t.about) text(s, L, (yy += 20 * Z), words, 400, C.ink2, 'left', a);
    yy = y + 47 + (t.name.length * 24 + t.about.length * 20) * Z;
    c.askY = yy + t.say.length * 21 * Z + 14 - c.y;
    const say = c.shut?.say ?? t.say;
    unit(yy + 7 * Z, yy + say.length * 21 * Z);
    for (const s of say) text(s, L, (yy += 21 * Z), words, c.shut?.weight ?? (asks && !c.folded ? 500 : 400), c.shut && t.st.k === 'failed' ? C.failed : t.st.k === 'rests' ? C.ink2 : C.ink, 'left', a * c.fresh);
    unit();
    if (c.shut) return g.restore(); // nothing hangs below its last line
    text(t.end, L, y + h - 20, small, 400, C.ink3, 'left', a);
    let fx = L;
    for (const f of t.foot) {
      const weight = f.is === 'work' ? 600 : 400;
      const [id, fy, w] = [`done:${c.id}`, y + h - 20 - (t.end ? 24 * Z : 0), width(m, f.text, small, weight)];
      text(f.text, fx, fy, small, weight, f.is === 'work' ? vendor(c) : f.is === 'failed' ? C.failed : f.opens && isOn(id) ? C.ink : C.ink3, 'left', a);
      if (f.opens && near > 0.5) hit(id, fx - 8, fy - 19, w + 16, 27 * Z);
      fx += w + 16;
    }
    g.restore();
  }
  // From far away: its name, and one word: that it asks, failed or has no room, else how many work for it.
  const farWord = (c: Chat): [string, string] => {
    const { k: is, text: says } = c.t.st;
    if (is === 'asks' || is === 'failed') return [(c.t.st.short ?? says).toLowerCase(), is === 'asks' ? C.waits : C.failed];
    if (is === 'limit') return [says[0]!.toLowerCase() + says.slice(1), C.ink1];
    return c.t.n.work ? [`${c.t.n.work} at work`, vendor(c)] : ['', ''];
  };
  const farName = (c: Chat, p: number, n: boolean) => {
    const [f, f2, h] = [p / k, 12.5 / k, c.h!];
    const top = n ? f2 * 1.35 : 0;
    // In px of the screen, because the letters are as large as they are whatever the map is.
    const room = Math.floor((2 * H - 24) * k);
    const name = c.name.split(': ')[0]!;
    const most = Math.max(1, Math.floor((h - 4 / k - top) / (f * 1.22)));
    let lines = name.split(' ').every((w) => widthAt(m, w, p, 600) <= room) ? wrapAt(m, name, p, 600, room, most) : [];
    const whole = lines.length > 0 && !lines.at(-1)!.endsWith('…');
    if (!whole && (!lines.length || most === 1)) {
      let i = name.length;
      while (i > 1 && widthAt(m, `${name.slice(0, i).trimEnd()}…`, p, 600) > room) i--;
      lines = [`${name.slice(0, i).trimEnd()}…`];
    }
    const high = lines.length * f * 1.22 + top;
    return { f, f2, lines, high, fits: whole && high <= h - (lines.length > 2 ? 3 : 6) / k };
  };
  let farSize = 0; // one size for all of them, so that no name is louder than another
  function far(c: Chat, alpha: number): void {
    farSize ||= [16, 14.5, 13].find((p) => m.chats.every((q) => q.h === undefined || farName(q, p, !!farWord(q)[0]).fits)) ?? 12;
    const [word, colour] = farWord(c);
    const n = !!word && farName(c, farSize, true).high <= c.h!;
    const { f, f2, lines, high } = farName(c, farSize, n);
    if (c.h! * k < 14) return; // no room for a word one can read
    const [x, y] = [c.x - H + 12, c.y - high / 2];
    if (loose && !stands(m, Y(y), Y(y + high - f2 * 0.3))) return;
    g.textAlign = 'left';
    g.globalAlpha = alpha;
    g.fillStyle = C.ink;
    g.font = font(f * k, 600);
    lines.forEach((s, i) => g.fillText(s, X(x), Y(y + f * (0.94 + i * 1.22))));
    if (!n) return;
    g.fillStyle = colour;
    g.font = font(f2 * k, 600);
    g.fillText(wrapAt(m, word, 12.5, 600, Math.floor((2 * H - 24) * k), 1)[0]!, X(x), Y(y + high - f2 * 0.3));
  }

  // In the view by names (names.ts): its name, whole, and one word.
  function named(c: Chat, alpha: number): void {
    const z = k / NAMES;
    const [lines, word, high] = [nameOf(m, c), wordOf(c), wordsHigh(m, c) * z];
    const [x, y] = [X(c.x - H) + 12 * z, Y(c.y) - high / 2];
    if (loose && !stands(m, y, y + high - 3 * z)) return;
    g.globalAlpha = alpha;
    g.textAlign = 'left';
    g.fillStyle = C.ink;
    g.font = font(13 * z, 600);
    lines.forEach((s, i) => g.fillText(s, px(x), px(y + (13 + i * 17) * z)));
    if (!word) return;
    g.fillStyle = word[1] === 'vendor' ? vendor(c) : C[word[1]];
    g.font = font(12 * z, 600);
    g.fillText(word[0], px(x), px(y + (lines.length * 17 + 12) * z));
  }
  // And the names of the groups, each above the first card of it.
  function headings(): void {
    const z = k / NAMES;
    for (const b of m.bunches) {
      const id = BUNCH + b.id;
      const held = m.held && m.held.id !== id && m.held.into === b.id;
      if (held) {
        const f = m.held!.own?.id === b.id ? m.held!.own!.ground : { x: b.frame.x - 10, y: b.frame.y, w: b.frame.w + 20, h: b.frame.h + 10 };
        box(f.x, f.y, f.w, f.h, one(m, 'card-r'));
        g.globalAlpha = 1;
        g.strokeStyle = C.edge;
        g.lineWidth = 1;
        g.stroke();
      }
      if (m.naming?.id === b.id) continue;
      for (const c of b.chats) {
        if (m.byName!.heads.get(c.id) !== b.id || c.inside < 0.5) continue;
        const [x, y] = [X(c.x - H), Y(c.y - c.h! / 2) - 6 * z];
        if (loose && !stands(m, y - 13 * z, y)) continue;
        const s = wrapAt(m, b.name, 13 * z, 600, 2 * H * k, 1)[0]!;
        g.globalAlpha = c.vis * lit(c.id);
        g.textAlign = 'left';
        g.fillStyle = id === m.hov ? C.ink : C.ink2;
        g.font = font(13 * z, 600);
        g.fillText(s, px(x), px(y));
        hit(id, c.x - H, c.y - c.h! / 2 - 26 / k, Math.max(widthAt(m, s, 13 * z, 600), 40) / k, 26 / k);
      }
    }
  }

  // What came out, under the one it came back to. One chat alone shows what it said before instead.
  function cameOut(c: Chat): void {
    const [L, R, alpha] = [c.x - H + 22, c.x + H - 22, c.vis * c.inside * near * (c.lone ? 1 : c.open)];
    if (c.lone) {
      let y = c.y + c.h! / 2 + 34;
      for (const s of c.says.slice(0, -1).slice(-4).reverse()) {
        const lines = wrap(m, s.text, words, 400, 2 * H - 100, 3);
        lines.forEach((l, i) => text(l, L, y + i * 20 * Z, words, 400, C.ink2, 'left', alpha));
        text(when(m, s.at), R, y, small, 400, C.ink3, 'right', alpha);
        y += lines.length * 20 * Z + 16;
      }
      return;
    }
    if (!c.listOn || c.listH! < 20) return;
    const lh = 27 * Z;
    const top = c.y + c.h! / 2 + 38;
    const over = overWords(m, c, 'agent');
    while (over.length > 1 && width(m, over.join(', '), small, 600) > R - L) over.pop();
    text(over.join(', '), L, top, small, 600, C.ink2, 'left', alpha * lit(c.id));
    const seen = new Set<string>();
    for (const { id, agent: a, lines, under, result, y: to, h } of c.list) {
      seen.add(id);
      let o = c.rows.get(id);
      if (!o) c.rows.set(id, (o = m.alive ? { y: to - lh, a: 0 } : { y: to, a: 1 }));
      if (Math.abs(to - o.y) > 0.1 || o.a < 0.99) m.moving = true;
      o.y += (to - o.y) * speed(9);
      o.a += (1 - o.a) * speed(6.5);
      const [y, hot, al] = [top + lh + o.y, isOn(id), alpha * o.a * lit(id, a.id)];
      unit(y - 12 * Z, y + ((lines.length - 1) * 20 + 17) * Z);
      if (whole) tick(L + 5.5, y - 5, 1.25, hot ? C.ink : C.ink2, al);
      lines.forEach((l, i) => text(l, L + 20, y + i * 20 * Z, words, result ? 500 : 400, result || hot ? C.ink : C.ink1, 'left', al));
      text(under, L + 20, y + ((lines.length - 1) * 20 + 17) * Z, small, 400, C.ink3, 'left', al);
      if (whole) hit(id, c.x - H, y - 19, 2 * H, h);
      unit();
    }
    for (const id of c.rows.keys()) if (!seen.has(id)) c.rows.delete(id);
    const more = c.t.n.done - c.listN + (c.now.agentsMore ?? 0);
    if (more <= 0) return;
    const last = c.list.at(-1);
    const [id, y] = [`done:${c.id}`, top + lh + (last ? last.y + last.h : 0)];
    text(`${more} more`, L + 20, y, small, 400, isOn(id) ? C.ink : C.ink3, 'left', alpha * lit(id));
    hit(id, c.x - H, y - 19, 2 * H, lh);
  }

  /* ---------- its agents ---------- */

  function mark(a: Agent): void {
    if (hidden(a)) return;
    const alpha = smooth(0.02, 0.2, a.app) * lit(a.id) * (isLive(a) ? 1 : a.chat.open) * a.chat.inside;
    if (isLive(a)) {
      if (a.st === 'failed' && a.chat.open > 0.5) {
        // A cross: who does not see red sees it too.
        dot(a.gx, a.gy, 6.5 * k, C.ground, alpha);
        g.globalAlpha = alpha;
        g.strokeStyle = C.failed;
        g.lineWidth = Math.max(1, 2 * k);
        g.beginPath();
        for (const d of [1, -1]) {
          g.moveTo(X(a.gx - 3.8), Y(a.gy - 3.8 * d));
          g.lineTo(X(a.gx + 3.8), Y(a.gy + 3.8 * d));
        }
        g.stroke();
        return;
      }
      const r = lerp(3.4, calm(m, a.chat) ? Math.min(4.2, (a.chat.dots ?? 14) * 0.41) : 4.2, a.chat.open);
      dot(a.gx, a.gy, (r + lerp(1, 2, a.chat.open)) * k, C.ground, alpha);
      dot(a.gx, a.gy, Math.max(1.6, r * k), a.st === 'failed' ? C.failed : vendor(a.chat), alpha);
      if (isSilent(m, a)) dot(a.gx, a.gy, r * 0.55 * k, C.ground, alpha);
    } else if (a.st === 'done' && a.w! > 0.5) tick(a.gx, a.gy, 1, C.ink2, alpha);
    else dot(a.gx, a.gy, Math.max(1.3, 2.4 * k), C.ink3, alpha * 0.75);
  }
  // Which names stand when there is no room for all: what failed, who is silent, then in order.
  const rank = (a: Agent) => (a.st === 'failed' ? 0 : isSilent(m, a) ? 1 : isLive(a) ? 2 : 3);
  const taken = new Map<Agent[], number[]>(); // the heights where names stand, for each part of a wing
  // Folded: the dots, and how many they are.
  function folded(c: Chat): void {
    const alpha = c.vis * c.inside * near * (1 - c.open);
    const list = foldedWords(m, c);
    list.forEach((s, i) => {
      const colour = s.endsWith('failed') ? C.failed : s.endsWith('finished') ? C.ink3 : C.ink2;
      const lines = c.kids.length ? c.foldH + 20 : 5 - (list.length - 1) * 9;
      const [x, y] = [c.x + H + (c.kids.length ? 34 : c.foldW + 14), c.y + lines + i * 18 * Z];
      if (alpha > 0.5) clear(x, y - 12, width(m, s, small), 16); // a talk between others may come by
      text(s, x, y, small, 400, colour, 'left', alpha * lit(c.id));
    });
  }
  function wings(c: Chat): void {
    if (c.open < 0.98) folded(c);
    if (c.open < 0.02) return c.agents.forEach(mark);
    if (calm(m, c)) return dots(c);
    for (const sd of WINGS) {
      const pitch = sd === 'L' ? c.pL : c.pR;
      if (!pitch) continue;
      const seen = smooth(9.5, 11.5, pitch * k) * near * smooth(0.6, 1, c.open);
      const tight = pitch * k < 16.6;
      for (const hf of HALVES) {
        const on: number[] = [];
        const live = c[hf][sd].filter((a) => a.w! > 0.5 && a.app > 0.5);
        taken.set(c[hf][sd], on);
        if (!tight) on.push(...live.map((a) => a.y));
        else {
          for (const a of [...live].sort((a, b) => rank(a) - rank(b) || live.indexOf(a) - live.indexOf(b))) {
            const ok = on.every((y) => Math.abs(y - a.y) >= 16.6 / k);
            if (ok) on.push(a.y);
            a.nm ??= ok ? 1 : 0;
            if (Math.abs(a.nm - Number(ok)) > 0.01) m.moving = true;
            a.nm = lerp(a.nm, Number(ok), speed(8));
          }
        }
        for (const a of c[hf][sd]) {
          mark(a);
          if (!hidden(a)) wordsOf(c, a, sd, seen * (tight ? (a.nm ?? 1) : 1));
        }
      }
    }
    if (near > 0.02 && c.open > 0.98) {
      if (c.big && !c.few) bundles(c); // of all others who finished stands in the list, or in the count on the card
      if (c.groups.length) heads(c);
    }
  }
  function wordsOf(c: Chat, a: Agent, sd: 'L' | 'R', seen: number): void {
    const { sg } = a;
    const live = isLive(a);
    const x = a.x + sg * 14;
    const align = sg > 0 ? 'left' : 'right';
    const alpha = smooth(0.7, 1, a.app) * lit(a.id) * smooth(0.45, 0.9, a.w!) * seen * c.inside;
    hit(a.id, sg > 0 ? a.x - 8 : a.x - 312, a.y - Math.max(3.5, a.hp! / 2), 320, Math.max(7, a.hp!));
    if (alpha < 0.02) return;
    const quiet = isSilent(m, a);
    let [fact, more, colour] = ['', '', C.ink3];
    if (quiet) [fact, more, colour] = [`Silent for ${lasted(m.now - a.last!)}`, why(a), C.ink2];
    else if (a.st === 'work') more = !c.big || c.brief[sd] || k > 1.35 ? doing(a) : '';
    else if (a.st === 'done') fact = c.big || a.end === null ? '' : when(m, a.end);
    else [fact, colour] = [`${a.st === 'failed' ? 'Failed' : 'Stopped'}${a.end === null ? '' : ` ${when(m, a.end)}`}`, a.st === 'failed' ? C.failed : C.ink3];
    const u = live ? a.u! : 0;
    const weight = quiet ? 600 : 400;
    const lines = wrap(m, a.name, words, weight, a.nw, a.nl ?? 1);
    const apart = Math.abs(a.y - c.y);
    const room = c.ext[sd] - a.rx - 26 + (sg < 0 ? (apart > 80 ? 120 : apart > 40 ? 60 : 0) : 0);
    const y = a.y - (lines.length - 1) * 8.5 + lerp(5, -3.5, u);
    const y2 = y + (lines.length - 1) * 17 * Z;
    unit(y - 11 * Z, y2 + (u > 0.4 ? 17 * Z : 0));
    if (!whole || lines.some((l) => sides && beside(X(x) - (sg < 0 ? width(m, l, words, weight) * k : 0), width(m, l, words, weight) * k))) return unit();
    lines.forEach((l, i) => text(l, x, y + i * 17 * Z, words, weight, !live ? C.ink3 : quiet || a.st === 'failed' || !c.big || isOn(a.id) ? C.ink : C.ink1, align, alpha));
    unit();
    const all = fact && more ? `${fact}${quiet ? '. ' : ' '}${more}` : fact || more;
    if (!all) return;
    if (u > 0.4) text(wrap(m, all, small, 400, Math.max(180, room), 1)[0], x, y2 + 17 * Z, small, 400, colour, align, alpha * smooth(0.4, 1, u));
    if (u >= 0.5) return;
    const w = width(m, lines.at(-1) ?? '', words, weight);
    const left = room - w - 12;
    const wf = fact ? width(m, fact, small) : 0;
    let s = width(m, all, small) <= left ? all : more && left >= 150 + wf ? (wrap(m, all, small, 400, left, 1)[0] ?? '') : fact && wf <= left + 64 ? fact : '';
    const x2 = x + sg * (w * (k < 0.97 ? 1.03 : 1) + 12 / Math.min(1, k));
    const fits = (t: string) => {
      const e = X(x2 + sg * width(m, t, small));
      return !m.auto || (e > 14 && e < m.VW - 14);
    };
    if (quiet && u < 0.1 && (!s || !fits(s))) s = lasted(m.now - a.last!);
    if (s && fits(s)) text(s, x2, y2, small, 400, colour, align, alpha * smooth(0.5, 0, u));
  }
  // Marks that lie close together: how many, in words.
  function bundles(c: Chat): void {
    const id = `done:${c.id}`;
    for (const sd of WINGS)
      for (const hf of HALVES) {
        const names = taken.get(c[hf][sd]) ?? [];
        let run: Agent[] = [];
        const end = () => {
          const [n, first, last] = [run.length, run[0], run.at(-1)];
          if (n > 2 && first && last) {
            const d = run.filter((q) => q.st === 'done').length;
            const s = [d && `${d} finished`, n > d && `${n - d} stopped`].filter(Boolean).join(', ');
            const { sg } = first;
            const x = sg > 0 ? Math.max(...run.map((q) => q.x)) : Math.min(...run.map((q) => q.x));
            const y = (first.y + last.y) / 2 + 4.5;
            const clear = names.every((n) => Math.abs(n + 5 - y) * k >= 16);
            if (clear) text(s, x + sg * 13, y, small, 400, isOn(id) ? C.ink : C.ink3, sg > 0 ? 'left' : 'right', near * lit(...run.map((q) => q.id)) * Math.min(...run.map((q) => 1 - q.w!)));
            hit(id, sg > 0 ? x + 6 : x - 126, y - 14, 120, 20);
          }
          run = [];
        };
        for (const a of c[hf][sd]) {
          if (a.app < 0.9 || a.hp! < 2) continue;
          const gone = !isLive(a) && a.w! < 0.5;
          if (!gone || a.head || (run[0] && run[0].indent !== a.indent)) end();
          if (gone) run.push(a);
        }
        end();
      }
  }
  // What a team is for, above the first one who stands there, and how far it is.
  function heads(c: Chat): void {
    const over = (a: Agent) => a.y - (a.app * a.hp!) / 2;
    // As much as there is room for, what matters first.
    const counts = (l: readonly Agent[], room: number) => {
      const n = countOf(m, l);
      const all = [n.work && `${n.work} at work`, n.failed && `${n.failed} failed`, n.done && c.big && !c.few && `${n.done} finished`, n.stopped && `${n.stopped} stopped`].filter(Boolean);
      while (all.length > 1 && width(m, all.join(', '), small) > room) all.pop();
      return all.join(', ');
    };
    const own = [...c.up.L, ...c.dn.L];
    const stands = (a: Agent) => a.app > 0.05 && !a.indent;
    const top = c.up.L.filter(stands).at(-1) ?? c.dn.L.find(stands);
    if (top) {
      const [x, y, s] = [top.x - 14, over(top) - 18, counts(own, 400)];
      const alpha = near * lit(...own.map((a) => a.id));
      const w = width(m, s, small);
      text(s, x, y, small, 400, C.ink3, 'right', alpha);
      text('Single agents', x - w - (k < 1 ? 16 : 12), y, words, 600, C.ink, 'right', alpha);
      c.headW = w + 16 + width(m, 'Single agents', words, 600);
    }
    for (const q of c.groups) {
      const l = q.list.filter((a) => a.app > 0.05);
      const a = q.up ? (l.filter((x) => x.half === 'up').at(-1) ?? (c.kids.length ? undefined : l[0])) : l[0]; // words stand on the line to those it leads
      if (!a) continue;
      const [x, y] = [a.x + 14, over(a) - (q.up ? 18 : 26)];
      const alpha = near * lit(...l.map((x) => x.id)) * Math.max(...l.map((x) => x.app));
      text(q.name, x, y, words, 600, C.ink, 'left', alpha);
      const x1 = x + width(m, q.name, words, 600) + 12;
      const room = (c.kids.length ? Math.min(...c.kids.map((o) => o.x)) - H - wide(m, 'fork') : c.x + c.ext.R + 60) - x1 - 14;
      text(counts(l, room), x1, y, small, 400, C.ink3, 'left', alpha);
    }
  }

  // With many agents: dots, the words of those with news, and what each team is for.
  function dots(c: Chat): void {
    const q = reading(m) * Z;
    const P = c.dots!;
    const shows = near * smooth(0.6, 1, c.open);
    // Words that never grow into giant letters.
    const sized = (size: number) => Math.max(least, Math.min(grown(m, size) * k, size * 1.12));
    const note = (s: string, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number, over = 18) => {
      if (alpha <= 0.01 || !s || !shown(Y(y), sized(size))) return;
      g.globalAlpha = Math.min(1, alpha);
      g.font = font(sized(size), weight);
      g.fillStyle = colour;
      g.textAlign = align;
      if (behind(X(x) - (align === 'left' ? 0 : m.measure(s, g.font)), Y(y) - size - over, Y(y))) return; // a title goes with its count
      g.fillText(s, px(X(x)), px(Y(y)));
    };
    for (const a of c.agents) {
      if (hidden(a)) continue;
      mark(a);
      hit(a.id, a.gx - (a.sg > 0 ? 14 : 26), a.gy - P / 2, 40, P);
    }
    for (const a of c.agents) {
      const { note: w, sg } = a;
      if (!w || (a.na ?? 0) <= 0.02 || hidden(a)) continue;
      const alpha = a.na! * shows * lit(a.id);
      const align = sg > 0 ? 'left' : 'right';
      const [top, low] = [a.ny! - w.h / 2 - (w.still ? 2 * q : 0), a.ny! + w.h / 2];
      const x = c.x + sg * (c.bow.L - bend(m, c, a.spot?.half === 'up' ? Math.min(0, low) : Math.max(0, top)) + 26);
      const y = c.y + top + 14 * q;
      const long = sg > 0 && !sides ? 0 : Math.max(...w.lines.map((t) => widthAt(m, t, sized(w.still ? 13 : words), w.weight)), ...w.under.map((t) => widthAt(m, t, sized(small))));
      const left = X(x) - (sg > 0 ? 0 : long);
      if (behind(left, Y(c.y + top), Y(c.y + low)) || beside(left, long) || (loose && !stands(m, Y(c.y + top), Y(c.y + low - 3 * q)))) continue;
      // Its line runs on to its words.
      const [x0, x1, ym] = [a.gx + sg * 6.5, x - sg * 5, y - 4.6 * q];
      if (Math.abs(ym - a.gy) > 2.5 && alpha > 0.02) {
        g.globalAlpha = alpha * 0.45;
        g.strokeStyle = C.ink3;
        g.lineWidth = Math.min(k, 1.12);
        stroke([[x0, a.gy, lerp(x0, x1, 0.6), a.gy, lerp(x0, x1, 0.4), ym, x1, ym]]);
      }
      w.lines.forEach((t, i) => note(t, x, y + i * 19 * q, w.still ? 13 : words, w.weight, C[w.colour], align, alpha, 0));
      w.under.forEach((t, i) => note(t, x, y + ((w.lines.length - 1) * 19 + 17 * (i + 1)) * q, small, 400, C[w.underColour], align, alpha, 0));
      if (shows > 0.5) hit(a.id, sg > 0 ? x - 10 : x - 330 * q, c.y + top - 3, 340 * q, w.h + 6);
    }
    for (const p of c.parts) {
      if (p.goesOn || (p.there ?? 0) * c.titles! < 0.02) continue;
      const [up, sg] = [p.half === 'up', p.side === 'L' ? -1 : 1];
      const alpha = smooth(0.24, 0.34, k) * smooth(0.6, 1, c.open) * p.there! * c.titles! * lit(...p.squad.list.map((a) => a.id));
      const align = sg > 0 ? 'left' : 'right';
      const lh = Math.max(20 * q, 16 / k);
      const y = c.y + (up ? -(p.head + 34 * Z) : p.head + 22 * Z);
      const x = c.x + sg * (c.bow.L - bend(m, c, up ? p.head : p.head + 30) + lerp(16, 26, c.flat ?? 0));
      const n = countOf(m, p.squad.list, p.squad.past);
      // Not "18 of 24": the engine forgets those that ended long ago, so nobody knows how many there were.
      const how = [n.work && `${n.work} at work`, n.failed && `${n.failed} failed`, n.done && !c.few && `${n.done} finished`, n.stopped && `${n.stopped} stopped`].filter(Boolean);
      // Nor over the line that goes down from him.
      const free = sg < 0 && !c.parent && m.roots.length > 1 ? x - m.him.x - one(m, 'him-r') - (m.roots.length > 3 ? 58 : wide(m, 'fork') + 14) : Infinity;
      while (how.length > 1 && width(m, how.join(', '), words) > Math.min(free, wide(m, 'note-w') + 10)) how.pop(); // the card has all of them
      unit(y - 16 * q, y + (up ? 20 * q : lh));
      note(p.squad.key, x, y - (up ? lh - 20 * q : 0), one(m, 'type-team'), 600, C.ink, align, alpha);
      note(how.join(', '), x, y + (up ? 20 * q : lh), words, 400, C.ink2, align, alpha);
      unit();
    }
  }

  /* ---------- what one points at says more, on the spot, and nothing moves for it ---------- */

  function tip(): void {
    const a = m.hov ? m.byId.get(m.hov) : undefined;
    if (a?.is !== 'agent' || a.app < 0.5 || dragged || hidden(a)) return;
    const result = a.now.result ? clean(a.now.result) : '';
    const over = `${{ done: 'Finished', failed: 'Failed', stopped: 'Stopped', work: '' }[a.st]}${a.end === null ? '' : ` ${when(m, a.end)}`}`;
    const s = a.st !== 'work' ? `${over}${result ? `. ${result}` : ''}` : isSilent(m, a) ? `Silent for ${lasted(m.now - a.last!)}${why(a) ? `. ${why(a)}` : ''}` : doing(a) || a.now.step || `At work for ${lasted(m.now - a.born)}`;
    const name = wrapAt(m, a.full, 14, 500, 340, 3);
    const lines = wrapAt(m, s, 13, 400, 340, 3);
    const w = Math.max(...name.map((t) => widthAt(m, t, 14, 500)), ...lines.map((t) => widthAt(m, t, 13))) + 28;
    const h = name.length * 19 + lines.length * 18 + 20;
    const ox = X(a.gx) + a.sg * 14 * k - a.sg * 14;
    const [x, y] = [a.sg > 0 ? ox : ox - w, clamp(Y(a.gy) - 24, 8, Math.max(8, m.VH - h - 60))];
    g.globalAlpha = 1;
    g.fillStyle = C.card;
    g.beginPath();
    g.roundRect(x, y, w, h, 10);
    lift(true, 1);
    g.fill();
    lift(false);
    g.strokeStyle = C.edge;
    g.lineWidth = 1;
    g.stroke();
    g.textAlign = 'left';
    let yy = y + 10;
    g.fillStyle = C.ink;
    g.font = font(14, 500);
    for (const t of name) g.fillText(t, Math.round(x + 14), Math.round((yy += 19) - 5));
    g.fillStyle = isSilent(m, a) ? C.ink : C.ink2;
    g.font = font(13);
    for (const t of lines) g.fillText(t, Math.round(x + 14), Math.round((yy += 18) - 3));
  }

  g.setTransform(sharp, 0, 0, sharp, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = C.ground;
  g.fillRect(0, 0, m.VW, m.VH);
  g.textBaseline = 'alphabetic';
  g.lineCap = 'round';
  const layer = (hand: boolean): void => {
    onTop = hand;
    const of = <T,>(all: readonly T[], ids: (o: T) => (string | undefined)[]): readonly T[] => (m.hand.size ? all.filter((o) => ids(o).every((id) => id !== undefined && m.hand.has(id)) === hand) : all);
    const chats = of(m.chats, (c) => [c.id]);
    const talks = of([...m.talks.values()], (t) => [t.a.id, t.b.id]);
    if (!hand) leads(); // a line never runs over a card, also not one between two that he holds
    if (!m.byName) for (const a of of(m.agents, (a) => [a.chat.id])) agentLine(a);
    if (!hand) for (const t of [...m.talks.values()].sort((a, b) => a.last - b.last)) talkLine(t);
    if (!m.byName) for (const t of talks) talk(t);
    if (!m.byName) for (const f of of(m.far, (f) => [f.here.id])) beyond(f);
    if (!hand && !m.byName) trips();
    if (!m.byName) names(of(m.bunches, (b) => [BUNCH + b.id]));
    else if (!hand) headings();
    for (const c of chats) {
      gone = c.inside < 0.5;
      card(c);
    }
    if (!m.byName) for (const c of chats) {
      gone = c.inside < 0.5;
      cameOut(c);
      wings(c);
    }
    gone = false;
    if (!hand && (m.chats.length || m.older.length)) him();
    if (chats.length && !m.byName) orders(of(m.roots, (c) => [c.id]));
  };
  layer(false);
  if (m.hand.size) layer(true);
  onTop = false;
  tip();
  g.globalAlpha = 1;
}
