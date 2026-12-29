// Draws the map as it stands now (layout.ts), as one looks at it (camera.ts). Sizes are given for the map; no word gets smaller
// on the screen than --m-type-least. Colour says who it is; yellow only: waits for him; red only: failed.
import { signOf } from '../../../calm/parts';
import { farKey } from './beyond';
import { foundPlace } from '../../../model';
import { usedAccount } from '../../../../shared/protocol';
import { LOOK } from '../../../both/words';
import { BUNCH, OLDER, howMany, isPair, type Bunch } from '../hands/places';
import { bend, reading } from './calm';
import { closed, closes, ends, farOut, highest, isCut, isLoose, isSeen, low, rests, rightOf, seat, stands } from './edge';
import { HALVES, NAMES, WINGS, calm, clamp, countOf, isLive, isSilent, lerp, mix, one, smooth, viewOf, wide, type Agent, type Chat, type Colour, type Far, type Model, type Msg, type Talk } from './model';
import { agentCurve, at, half, leadCurves, ownFrom, part, tripCurves, type Curve } from './paths';
import { farWay, isOnWay, isWay, orderOf, waysOf } from './heard';
import { isBeside, lineOf, meets, over, seenOn, type Box } from './beside';
import { hasDot, nameOf, wordOf, wordsHigh } from './names';
import { headed, inSight, isHidden, lettering, ownPart, shownNow, thick, type Shown, type TalkLine } from './lettering';
import { roofOf } from './rows';
import { shortName } from '../../../components/icons';
import { clean, font, grown, width, widthAt, wrap, wrapAt } from './text';
import { foldedWords, RING } from './layout';
import { NOT_HEARD } from '../../../told';
import { calls, doing, lasted, overWords, plural, short, since, TOLD, when, why } from './world';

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
  const lit = (...ids: string[]) => (!onTop && m.joined && !ids.some((i) => m.joined!.has(i) || calls(m.byId.get(i))) ? one(m, m.heard ? 'dim-heard' : 'dim') : 1);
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
  const slid = !you || !!you.on || m.hisX !== null || m.hisY !== null; // he is drawn at the edge, away from his place
  const loose = isLoose(m);
  const sides = closes(m);
  let whole = true; // words that belong together stand there all, or none of them does. In px of the map
  const unit = (y0?: number, y1 = 0) => void (whole = y0 === undefined || !loose || stands(m, Y(y0), Y(y1), onCard));
  // y: of the window. x0, x1: at the sides only where the app shows it so; by hand he sees that a word goes on.
  const shown = (y: number, z: number) => whole && (!loose || stands(m, y - z * 0.75, y, onCard));
  const beside = (x0: number, long: number) => sides && (x0 < 4 || x0 + long > rightOf(m) - 4);

  /* ---------- tools ---------- */

  // The sentence at the top left has its own ground. Words that would be half behind it are left out; cards go under it.
  let onCard: Chat | null = null;
  const behind = (x0: number, y0: number, y1: number) => !onCard && x0 < m.top.right + 12 && y0 < m.top.bottom + 6 && y1 > 0;
  // px of the window: letters stay as large as one can read them, however small the map is
  function drawn(size: number): number {
    const z = grown(m, size) * k;
    return z < least && k > 0.5 ? least : z;
  }
  // Says whether it stands there.
  function text(s: string | undefined, x: number, y: number, size: number, weight: number, colour: string, align: Align, alpha: number): boolean {
    if (alpha <= 0.01 || !s) return false;
    const z = drawn(size);
    if (!shown(Y(y), z)) return false;
    g.globalAlpha = Math.min(1, alpha);
    g.font = font(z, weight);
    g.fillStyle = colour;
    g.textAlign = align;
    const long = align === 'left' && !sides ? 0 : widthAt(m, s, z, weight);
    if (beside(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), long)) return false;
    if (behind(X(x) - (align === 'left' ? 0 : align === 'center' ? long / 2 : long), Y(y) - z, Y(y))) return false;
    g.fillText(s, px(X(x)), px(Y(y)));
    return true;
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
      if ((!c.parent && !c.his) || m.loud.has(c.id) || (m.heard && isWay(m, c))) continue; // a talk now is the line itself
      const from = c.parent?.id ?? 'you';
      const way = leadCurves(m, c);
      const alpha = c.vis * both(c.id, from) * isThere(c, way);
      const key = from + alpha.toFixed(2);
      if (!sets.has(key)) sets.set(key, { alpha, ways: [] });
      const failed = c.t.st.k === 'failed';
      if (failed || c.t.st.k === 'limit') {
        const n = ownFrom(m, c, way);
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

  const hidden = (a: Agent) => isHidden(m, a);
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
    const { line, ux, uy, long, high } = headed(way, w, k);
    g.globalAlpha = alpha;
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = w * k;
    g.lineCap = 'butt';
    stroke(line);
    g.lineCap = 'round';
    g.setLineDash([]); // the head is whole
    const [x, y] = [e[6] - ux * 1.5, e[7] - uy * 1.5];
    g.beginPath();
    g.moveTo(X(x), Y(y));
    g.lineTo(X(x - ux * long - uy * high), Y(y - uy * long + ux * high));
    g.lineTo(X(x - ux * long + uy * high), Y(y - uy * long - ux * high));
    g.closePath();
    g.fill();
  }
  // The line to who works for him or for another chat goes with his place, and with a card that is not drawn where the line would
  // begin or end in sight.
  function isThere(c: Chat, way: readonly Curve[]): number {
    const [[sx, sy], [ex, ey]] = [way[0]!, way.at(-1)!.slice(6) as [number, number]];
    const end = (!c.parent && you?.on !== null) || isSeen(m, X(ex), Y(ey)) ? c.inside : 1;
    return Math.min(end, c.parent && isSeen(m, X(sx), Y(sy)) ? c.parent.inside : 1);
  }
  const inWindow = (x: number, y: number): boolean => isSeen(m, X(x), Y(y));
  // Whether the line of such words is drawn, and he sees the part of it at which they stand.
  function hasLine({ of, who, box: b }: Shown['block']): boolean {
    const [c] = who;
    const line = of === 'you' ? ownPart(m, c) : viewOf(m).lettering?.lines.get(of);
    if (!line) return true;
    const led = of === 'you' ? c : leds.get(of);
    if (led && isThere(led, line.way) < 0.5) return false;
    return isBeside(line, b, inWindow);
  }
  const sees = m.byName ? Math.min : Math.max; // by names no words say who the other one is: both have to stand there
  function talkLine({ t, way, from, hot, lead }: TalkLine): void {
    const alpha = (inHand(t.a.id, t.b.id) ? 1 : lit(t.key)) * Math.min(t.a.vis, t.b.vis) * sees(t.a.inside, t.b.inside);
    if (t.now || hot || !lead) arrow(way, t.now && from ? vendor(from) : C.ink, alpha * (t.now || hot ? 1 : inkLead), thick(m, { t, hot }), !!from);
  }
  // Words on a line, whole or not at all: not at the edge of the window, nor under a band or behind the sentence, and not where both
  // who talk are outside. His order on the line on which he stands at the edge begins beside him.
  function boxNow(block: Shown['block']): Box | null {
    const { box, of, who, to } = block;
    if (who.every((c) => c.inside < 0.5)) return null;
    let b = box;
    if (you?.on || m.hisX !== null) {
      const R = Math.max(one(m, 'him-r') * k, 17) / k;
      const from = you!.x + R + 10 / k;
      if (of === 'you' && to !== undefined && who[0] === you!.on && from > b[0]) {
        b = [from, b[1], from + b[2] - b[0], b[3]];
        if (b[2] > to) return null;
      } else if (over(b, [-Infinity, you!.y - R, you!.x + R, you!.y + R], 4 / k)) return null;
    }
    // His lines came nearer to words that had their place before he moved the map.
    if (his.some((l) => meets(l, b, 4))) return null;
    return inSight(m, b) && hasLine(block) ? b : null;
  }
  function letter({ block: { id, of, who, right, rows, after }, a }: Shown): void {
    const b = there.get(id);
    if (!b || (after && !there.has(after))) return;
    const [c, d] = who;
    const alpha = near * a * (d ? lit(of) * Math.min(c.vis, d.vis) : c.vis * both(c.id, 'you'));
    for (const r of rows) text(r.s, right ? b[2] : b[0], b[1] + r.y, r.size, r.weight, C[r.colour] ?? C.ink2, right ? 'right' : 'left', alpha);
    if (near >= 0.5) hit(of, b[0] - 6, b[1] - 6, b[2] - b[0] + 12, b[3] - b[1] + 12);
  }

  // Who heard a sentence: whole where they have it, broken where they only may have it. So is the way by which it came.
  function edgeOf(heard: 'has' | 'may'): void {
    g.strokeStyle = heard === 'has' ? C.ink : C.ink2;
    g.lineWidth = heard === 'has' ? 1.6 : 1.2;
    if (heard === 'may') g.setLineDash([5, 4]);
  }
  function heardWays(): void {
    const all = waysOf(m);
    const any = all.some((w) => w.on);
    for (const { from, to, way, holds, on } of all) {
      const e = way.at(-1)!;
      const bare = (c: Chat | null, x: number, y: number) => !!c && c.inside < 0.5 && inWindow(x, y); // it would begin or end at a card that is not drawn
      if (bare(to, e[6], e[7]) || bare(from, way[0]![0], way[0]![1])) continue;
      if (!holds) g.setLineDash([5, 5]);
      arrow(way, holds ? C.ink : C.ink2, (any && !on ? 0.4 : 1) * to.vis * (from?.vis ?? 1), (on ? 2.6 : holds ? 1.8 : 1.4) / k, true);
      g.setLineDash([]);
    }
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
    const went = farWay(m, f);
    if (went) {
      const [s, e] = went.out ? [y0, y1] : [y1, y0];
      if (!went.holds) g.setLineDash([5, 5]);
      arrow([[x, s, x, lerp(s, e, 0.33), x, lerp(s, e, 0.67), x, e]], went.holds ? C.ink : C.ink2, alpha, (went.holds ? 1.8 : 1.4) / k, true);
      g.setLineDash([]);
    } else arrow([[x, from, x, lerp(from, to, 0.33), x, lerp(from, to, 0.67), x, to]], now && f.mine !== null ? vendor(f.mine ? c : f) : C.ink, alpha * (now || hot ? 1 : inkLead), (now ? one(m, 'line-talk') : one(m, 'line-talk', 1)) * (hot ? 1.25 : 1), f.mine !== null);
    const top = Math.min(y0, y1) + 31 * Z;
    const [says, tells] = !m.heard || went ? [lines, near] : [[], 0];
    says.forEach((l, i) => text(l, x + 25, top + i * 20 * Z, words, now ? 500 : 400, now ? C.ink : C.ink2, 'left', alpha * near));
    text(f.count > 1 || !lines.length ? `${plural(f.count, 'message')}, the last at ${when(m, f.last)}` : when(m, f.last), x + 25, top + lines.length * 20 * Z, small, 400, C.ink3, 'left', alpha * tells);
    hit(key, x - 14, Math.min(y0, y1) + 4, 2 * H - 20, f.long - 8);

    const [id, w, y] = [`beyond:${key}`, 2 * H - 40, f.below ? y1 : y1 - f.h];
    box(c.x - H, y, w, f.h, one(m, 'card-r'));
    g.globalAlpha = alpha;
    g.fillStyle = C.ground;
    g.fill();
    const heard = m.heard?.chats.get(f.id)?.heard;
    g.strokeStyle = isOn(id) ? vendor(f) : C.edge;
    g.lineWidth = 1;
    if (heard) edgeOf(heard);
    g.stroke();
    g.setLineDash([]);
    const L = c.x - H + one(m, 'card-pad');
    const room = w - 2 * one(m, 'card-pad');
    sign(f, L + 6.5, y + 22 * Z, 6.5, alpha * near);
    text(wrap(m, [`In ${f.project}`, m.heard?.words.get(f.id)?.short].filter(Boolean).join(' · '), small, 400, room - 20, 1)[0], L + 20, y + 26.5 * Z, small, 400, C.ink2, 'left', alpha * near);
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
      const ends = 'result' in q.path ? [q.path.result.chat] : 'order' in q.path ? [q.path.order] : 'back' in q.path ? [q.path.back] : [q.path.from, q.path.to];
      if (ends.every((c) => c.inside < 0.5)) continue; // nor is its line there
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

  /* ---------- him ---------- */

  function him(): void {
    const r = one(m, 'him-r');
    const { x, y } = you ?? m.him;
    const seen = !!you;
    gone = !seen;
    hit('you', x - r, y - r, 2 * r, 2 * r);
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
    if (m.older.length && !slid) text(older, x, olderAt.y, small, 400, isOn('older') ? C.ink : C.ink3, 'center', near * lit('older'));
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
      const pair = isPair(b.id) && near > 0.5; // what the two do is never cut off by the question
      const s = wrapAt(m, b.name, size, 600, Math.floor((near < 0.5 ? next - x : 2 * H) * k - (pair ? 14 + widthAt(m, howMany(m, b), Math.max(least, grown(m, small) * k)) : 0)), 1)[0]!;
      const [sx, sy] = [X(x), Y(top) - Math.max(5, 14 * k)];
      const long = widthAt(m, s, size, 600);
      if (!shown(sy, size) || beside(sx, long)) continue;
      const few = Math.max(least, grown(m, small) * k);
      const count = howMany(m, b);
      const ends = long + 12 + widthAt(m, count, few);
      const both = near > 0.5 && !!count && (pair || s === b.name) && ends <= 2 * H * k + 1;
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
        const look = count === LOOK;
        g.fillStyle = look ? C.ink : C.ink2;
        g.fillText(count, px(sx + long + 12), px(sy));
        if (look) {
          g.fillStyle = C.ink3;
          g.fillRect(px(sx + long + 12), px(sy) + 3, widthAt(m, count, few), 1);
        }
      }
      const high = Math.max(28 * k, 26);
      hit(id, x - 8 / k, top - high / k, (all + 16) / k, high / k);
    }
  }

  /* ---------- a chat ---------- */

  function card(c: Chat): void {
    onCard = c;
    cardOf(c);
    onCard = null;
  }
  function cardOf(c: Chat): void {
    const alpha = c.vis * lit(c.id) * c.inside;
    const { t } = c;
    const [cx, cy, cx1, cy1] = closed(m, c); // what is seen of it: at the edge it is closed
    const h = c.h!;
    const [x, y, asks] = [c.x - H, c.y - h / 2, c.asks !== null];
    const r = one(m, 'card-r');
    if (m.heard && alpha > 0.05) {
      // Who stepped back is still a card: no line shows through it.
      g.globalAlpha = c.vis * c.inside;
      g.fillStyle = C.ground;
      box(cx, cy, cx1 - cx, cy1 - cy, r);
      g.fill();
    }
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
    const heard = m.heard?.chats.get(c.id)?.heard;
    if (heard && !asks) edgeOf(heard);
    const says = asks || t.st.k === 'failed' || m.picked.has(c.id) || heard;
    const bright = c.vis * c.inside; // where he is he sees also on a card that stepped back
    if (isOn(c.id) && !says) g.globalAlpha = bright;
    g.stroke();
    g.setLineDash([]);
    // Its edge says something else already: that he is on it, or has it open, stands around it.
    if (isOn(c.id) && says) {
      g.globalAlpha = bright;
      const out = 4 / k;
      g.strokeStyle = vendor(c);
      g.lineWidth = 1.6;
      box(cx - out, cy - out, cx1 - cx + 2 * out, cy1 - cy + 2 * out, r + out);
      g.stroke();
    }
    g.globalAlpha = alpha;
    if (gone) hit(c.id, x, y, 2 * H, h);
    else hit(c.id, cx, cy, cx1 - cx, cy1 - cy);
    // The words of one that stepped back stay as strong as they are today in such a case: 4.5:1.
    const strong = m.heard && lit(c.id) < 1 ? (alpha * one(m, 'dim')) / one(m, 'dim-heard') : alpha;
    if (m.byName) return named(c, strong);
    if (near < 0.6) far(c, strong * (1 - near / 0.6));
    const a = strong * smooth(0.4, 1, near);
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
    // Where it runs when that is outside the app, unless that stands in place of an account nobody knows, and for whom it works.
    const by = c.parent ? short(c.parent, c) : c.by;
    // A long time does not lie on the account; the card says it below.
    const word = m.heard?.words.get(c.id);
    const long = (s: string, w: number) => widthAt(m, s, drawn(small), w) / k;
    const cut = (s: string, w: number, room: number) => (long(s, w) <= room ? s : room > 0 ? wrapAt(m, s, drawn(small), w, Math.floor(room * k), 1)[0]! : '');
    const room = R - L - 20;
    const full = room - 8 - long(c.account, 500); // beside its account
    const wl = word ? long(word.short, 600) + 16 : 0;
    const st = word ? (long(t.st.text, 600) + wl <= full - 4 ? t.st.text : asks || t.st.k === 'failed' || t.st.k === 'limit' || t.st.k === 'silent' ? (t.st.short ?? t.st.text) : '') : width(m, t.st.text, small, 600) > full ? wrap(m, t.st.short ?? t.st.text, small, 600, full, 1)[0]! : t.st.text;
    // What it heard and that it needs him stand whole as long as they can; its account gives way, its sign says whose model it is.
    const heardOf = word && cut(word.short, 600, room - (st ? long(st, 600) + 16 : 0));
    const beyond = heardOf === undefined ? 0 : long(heardOf, 600) + (st ? long(st, 600) + 16 : 0) + 12;
    const account = !beyond ? c.account : ([c.account, shortName({ id: '', name: c.account })].find((s) => long(s, 500) <= room - beyond) ?? '');
    text(account, L + 20, yy, small, 500, vendor(c), 'left', a);
    const x1 = L + 28 + long(account, 500);
    const place = usedAccount(c.now) && (c.now.found || c.now.openElsewhere) ? `in ${foundPlace(c.now)}` : '';
    const beside = [place && by ? `${place}, for ${by}` : '', place, by ? `for ${by}` : ''].find((s) => s && width(m, s, small) <= R - wl - width(m, st, small, 600) - 16 - x1);
    text(beside, x1, yy, small, 400, C.ink2, 'left', a);
    const loud = t.st.k === 'limit' || t.st.k === 'silent'; // it stands still, but nothing failed
    text(st, R, yy, small, asks || t.st.k === 'failed' || loud ? 600 : 400, asks ? C.waits : t.st.k === 'failed' ? C.failed : loud ? C.ink : C.ink3, 'right', a);
    if (word) {
      const weight = asks || t.st.k === 'failed' || loud ? 600 : 400;
      const x2 = st ? R - long(st, weight) - 8 : R;
      if (st) text('·', x2, yy, small, 400, C.ink3, 'center', a);
      text(heardOf, st ? x2 - 8 : R, yy, small, word.strong ? 600 : 400, word.strong ? C.ink : C.ink2, 'right', a);
    }
    yy += 6;
    unit(yy + 10 * Z, yy + t.name.length * 24 * Z);
    for (const s of t.name) text(s, L, (yy += 24 * Z), one(m, 'type-name'), 600, C.ink, 'left', a);
    unit();
    for (const s of c.shut?.about ?? t.about) text(s, L, (yy += (c.builds ? 23 : 20) * Z), words, c.builds ? 500 : 400, c.builds ? C.ink : C.ink2, 'left', a);
    yy = y + 47 + (t.name.length * 24 + t.about.length * (c.builds ? 23 : 20)) * Z;
    c.askY = yy + t.say.length * 21 * Z + 14 - c.y;
    const say = c.shut?.say ?? c.begins ?? t.say;
    unit(yy + 7 * Z, yy + say.length * 21 * Z);
    if (t.told) notHeard(c, say, L, R, yy, a * c.fresh);
    else for (const s of say) text(s, L, (yy += 21 * Z), words, c.shut?.weight ?? (asks && !c.folded ? 500 : 400), c.shut && t.st.k === 'failed' ? C.failed : t.st.k === 'rests' ? C.ink2 : C.ink, 'left', a * c.fresh);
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
  // What nobody told him, as the line of a task's end: the ring, the words of the app stronger than those of an agent or the model, and a
  // line below all of it, as they are pressed for themselves. y: the last line above it stands there.
  function notHeard(c: Chat, say: readonly string[], x0: number, x1: number, y: number, alpha: number): void {
    const id = TOLD + c.id;
    const head = `${NOT_HEARD}:`;
    const x = x0 + RING;
    say.forEach((s, i) => {
      const at = y + (i + 1) * 21 * Z;
      const bold = !i && s.startsWith(head) ? head : '';
      const wide = bold ? widthAt(m, bold, drawn(words), 500) / k : 0;
      const rest = s.slice(bold.length);
      const there = [text(bold, x, at, words, 500, C.ink, 'left', alpha), text(rest, x + wide, at, words, 400, C.ink1, 'left', alpha)];
      if (!there.includes(true)) return;
      g.strokeStyle = isOn(id) ? C.ink1 : C.edge;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(X(x), Y(at + 4));
      g.lineTo(X(x + wide) + widthAt(m, rest, drawn(words)), Y(at + 4));
      g.stroke();
      if (i) return;
      g.strokeStyle = C.ink2;
      g.lineWidth = 1.6 * k;
      g.beginPath();
      g.arc(X(x0 + 5.5), Y(at - 5), 4 * k, 0, 7);
      g.stroke();
    });
    if (near > 0.5) hit(id, x0 - 6, y + 3 * Z, x1 - x0 + 12, say.length * 21 * Z + 4);
  }
  // From far away: its name, and one word: that it asks, failed or has no room, else how many work for it.
  const farWord = (c: Chat): [string, string] => {
    const { k: is, text: says } = c.t.st;
    if (is === 'asks' || is === 'failed') return [(c.t.st.short ?? says).toLowerCase(), is === 'asks' ? C.waits : C.failed];
    if (is === 'limit') return [says[0]!.toLowerCase() + says.slice(1), C.ink1];
    return c.t.n.work ? [`${c.t.n.work} at work`, vendor(c)] : ['', ''];
  };
  // How it stands, with the signs of the tabs and the list of chats: a triangle asks him, an octagon with a cross failed, a dot is at work.
  // As large on the screen however far away he is, at the upper right corner of its card.
  const [SIGN, INTO] = [5, 11]; // px of the screen: half of it, and how far inside the card its middle stands
  const hasSign = (c: Chat): boolean => ['asks', 'failed', 'works'].includes(c.t.st.k);
  function standing(c: Chat, alpha: number): void {
    if (!hasSign(c)) return;
    const { k: is } = c.t.st;
    const high = c.h! * k;
    const r = clamp(high / 2 - 1.5, 3, SIGN);
    const [x, y] = [X(c.x + H) - INTO, Y(c.y) - high / 2 + Math.min(INTO, high / 2)];
    if (is === 'works') return dot((x - m.tx) / k, (y - m.ty) / k, r * 0.8, C.ink, alpha);
    const to = (all: readonly (readonly [number, number])[]) => all.forEach(([dx, dy], i) => (i ? g.lineTo(x + dx * r, y + dy * r) : g.moveTo(x + dx * r, y + dy * r)));
    g.globalAlpha = alpha;
    g.fillStyle = is === 'asks' ? C.waits : C.failed;
    g.beginPath();
    to(is === 'asks' ? [[0, -0.9], [1, 0.85], [-1, 0.85]] : [[-0.4, -1], [0.4, -1], [1, -0.4], [1, 0.4], [0.4, 1], [-0.4, 1], [-1, 0.4], [-1, -0.4]]);
    g.closePath();
    g.fill();
    if (is === 'asks') return;
    g.strokeStyle = C.card;
    g.lineWidth = r * 0.3;
    g.beginPath();
    for (const d of [1, -1]) to([[-0.4, -0.4 * d], [0.4, 0.4 * d]]);
    g.stroke();
  }
  const farRoom = (c: Chat): number => (2 * H - 24) * k - (hasSign(c) ? INTO + 6 : 0); // px of the screen for a name
  const farName = (c: Chat, p: number, n: boolean) => {
    const [f, f2, h] = [p / k, 12.5 / k, c.h!];
    const top = n ? f2 * 1.35 : 0;
    // In px of the screen, because the letters are as large as they are whatever the map is.
    const room = Math.floor(farRoom(c));
    const name = c.builds || (c.twin ? c.name : c.name.split(': ')[0]!);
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
  const NAMED = 44; // px: with less room than this only the beginning of a word would stand there
  let farSize = 0; // one size for all of them, so that no name is louder than another
  function far(c: Chat, alpha: number): void {
    standing(c, alpha);
    if (farRoom(c) < NAMED) return;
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
    if (hasDot(c)) dot(c.x + H - 12 / NAMES, (y + 8.5 * z - m.ty) / k, 3 * z, C.ink, alpha);
    const said = m.heard?.words.get(c.id);
    if (said) {
      const [wx, wy] = [px(x), px(y + (lines.length * 17 + 12) * z)];
      const size = Math.max(12, 12 * z);
      const long = (s: string, of = said.strong ? 600 : 400) => widthAt(m, s, size, of);
      const waits = word && word[1] !== 'vendor' ? word[0] : '';
      // Both words beside each other: where that is too long, the time goes.
      const [GAP, room] = [10, 2 * H * k - 24 * z];
      const says = waits && long(said.text) + GAP + long(waits, 600) > room ? said.short : said.text;
      g.fillStyle = said.strong ? C.ink : C.ink2;
      g.font = font(size, said.strong ? 600 : 400);
      g.fillText(says, wx, wy);
      g.font = font(size, 600);
      if (word && word[1] !== 'vendor') {
        g.fillStyle = C[word[1]];
        g.fillText(word[0], wx + long(says) + GAP, wy);
      }
      return;
    }
    if (!word) return;
    g.fillStyle = word[1] === 'vendor' ? vendor(c) : C[word[1]];
    g.font = font(Math.max(12, 12 * z), 600);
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
        // How many it is says where the group ends: with who asks him where that has room, and rather than the end of a long name.
        const [size, few, room] = [13 * z, Math.max(12, 12 * z), 2 * H * k];
        const all = howMany(m, b);
        const own = widthAt(m, b.name, size, 600) + 12;
        const count = own + widthAt(m, all, few) <= room ? all : isPair(b.id) ? '' : all.split(',')[0]!;
        const s = wrapAt(m, b.name, size, 600, room - (count ? 12 + widthAt(m, count, few) : 0), 1)[0]!;
        const long = widthAt(m, s, size, 600);
        g.globalAlpha = c.vis * lit(c.id);
        g.textAlign = 'left';
        g.fillStyle = id === m.hov ? C.ink : C.ink2;
        g.font = font(size, 600);
        g.fillText(s, px(x), px(y));
        g.fillStyle = C.ink2;
        g.font = font(few);
        if (count) g.fillText(count, px(x + long + 12), px(y));
        hit(id, c.x - H, c.y - c.h! / 2 - 26 / k, Math.max(count ? long + 12 + widthAt(m, count, few) : long, 40) / k, 26 / k);
      }
    }
  }

  // What came out, under the one it came back to. One chat alone shows what it said before instead.
  function cameOut(c: Chat): void {
    const [L, R, alpha] = [c.x - H + 22, c.x + H - 22, c.vis * c.inside * near * (c.lone ? 1 : c.open)];
    if (c.lone) {
      let y = c.y + c.h! / 2 + 34;
      const all = (c.doing?.step ? c.says : c.says.slice(0, -1)).slice(-4).reverse();
      const room = Math.min(2 * H - 100, R - L - 14 - Math.max(0, ...all.map((s) => width(m, when(m, s.at), small)))); // the time beside them may have its day
      for (const s of all) {
        const lines = wrap(m, s.text, words, 400, room, 3);
        lines.forEach((l, i) => text(l, L, y + i * 20 * Z, words, 400, C.ink2, 'left', alpha));
        text(when(m, s.at), R, y, small, 400, C.ink3, 'right', alpha);
        y += lines.length * 20 * Z + 16;
      }
      return;
    }
    if (!c.listOn) return;
    const lh = 27 * Z;
    const top = c.y + c.h! / 2 + 38;
    // What stands below may still glide away: a row comes, and can be pressed, once its room is there.
    const roof = roofOf(m, c);
    const n = c.list.findIndex((o) => top + lh + o.y + ((o.lines.length - 1) * 20 + 21) * Z > roof);
    const there = n < 0 ? c.list : c.list.slice(0, n);
    if (there.length) {
      const over = overWords(m, c, 'agent');
      while (over.length > 1 && width(m, over.join(', '), small, 600) > R - L) over.pop();
      text(over.join(', '), L, top, small, 600, C.ink2, 'left', alpha * lit(c.id));
    }
    for (const { id, agent: a, lines, under, result, y: to, h } of there) {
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
    for (const id of c.rows.keys()) if (!there.some((o) => o.id === id)) c.rows.delete(id);
    const more = c.t.n.done - c.listN + (c.now.agentsMore ?? 0);
    const last = c.list.at(-1);
    const [id, y] = [`done:${c.id}`, top + lh + (last ? last.y + last.h : 0)];
    if (more <= 0 || y + 4 * Z > roof) return;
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
  // The words under him: where they stand, and where they end.
  const older = plural(m.older.length, 'older chat');
  const olderAt = { y: m.him.y + one(m, 'him-r') + OLDER, right: m.him.x + width(m, older, small) / 2 };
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
    const span = c.ext[sd] - a.rx - 26 + (sg < 0 ? (apart > 80 ? 120 : apart > 40 ? 60 : 0) : 0);
    // Left of a wing the words under him may stand: what is said beside a name ends before them, whole or not at all.
    const roomAt = (y: number) => (sg < 0 && m.older.length && !slid && Math.abs(y - olderAt.y) < 17 ? Math.min(span, x - olderAt.right - 12) : span);
    const y = a.y - (lines.length - 1) * 8.5 + lerp(5, -3.5, u);
    const y2 = y + (lines.length - 1) * 17 * Z;
    unit(y - 11 * Z, y2 + (u > 0.4 ? 17 * Z : 0));
    if (!whole || lines.some((l) => sides && beside(X(x) - (sg < 0 ? width(m, l, words, weight) * k : 0), width(m, l, words, weight) * k))) return unit();
    lines.forEach((l, i) => text(l, x, y + i * 17 * Z, words, weight, !live ? C.ink3 : quiet || a.st === 'failed' || !c.big || isOn(a.id) ? C.ink : C.ink1, align, alpha));
    unit();
    const all = fact && more ? `${fact}${quiet ? '. ' : ' '}${more}` : fact || more;
    if (!all) return;
    const under = roomAt(y2 + 17 * Z);
    const brief = quiet ? lasted(m.now - a.last!) : '';
    const below = under === span ? wrap(m, all, small, 400, Math.max(180, under), 1)[0] : [all, brief].find((s) => width(m, s, small) <= under);
    if (u > 0.4) text(below, x, y2 + 17 * Z, small, 400, colour, align, alpha * smooth(0.4, 1, u));
    if (u >= 0.5) return;
    const w = width(m, lines.at(-1) ?? '', words, weight);
    const room = roomAt(y2);
    const left = room - w - 12;
    const wf = fact ? width(m, fact, small) : 0;
    const before = room < span;
    let s = width(m, all, small) <= left ? all : before ? '' : more && left >= 150 + wf ? (wrap(m, all, small, 400, left, 1)[0] ?? '') : fact && wf <= left + 64 ? fact : '';
    const x2 = x + sg * (w * (k < 0.97 ? 1.03 : 1) + 12 / Math.min(1, k));
    const fits = (t: string) => {
      const e = X(x2 + sg * width(m, t, small));
      return !m.auto || (e > 14 && e < rightOf(m) - 14);
    };
    if (quiet && u < 0.1 && (!s || !fits(s))) s = brief;
    if (before && width(m, s, small) > left) return;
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
    const shows = near * smooth(0.6, 1, c.open) * c.inside;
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
      const alpha = smooth(0.24, 0.34, k) * smooth(0.6, 1, c.open) * c.inside * p.there! * c.titles! * lit(...p.squad.list.map((a) => a.id));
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

  // The words of a talk that have no place beside its line, or not all of them.
  function tipOf(head: string, says: string, foot: string, [x0, y0]: readonly [number, number]): void {
    const rows = [
      ...wrapAt(m, head, 14, 500, 340, 2).map((s) => [s, 14, 500, 19, C.ink] as const),
      ...wrapAt(m, says, 14, 400, 340, 5).map((s) => [s, 14, 400, 20, C.ink2] as const),
      [foot, 13, 400, 18, C.ink3] as const,
    ];
    const w = Math.max(...rows.map(([s, size, weight]) => widthAt(m, s, size, weight))) + 28;
    const h = rows.reduce((n, r) => n + r[3], 22);
    const [sx, sy] = [X(x0), Y(y0)];
    const free = rightOf(m); // the side lies over the rest
    const whole = (x: number, y: number) => {
      const left = clamp(x, 8, Math.max(8, free - w - 8));
      const least = highest(m, left);
      return [left, clamp(y, least, Math.max(least, low(m) - h - 60))] as const;
    };
    // The buttons of a card lie over all that is drawn here, so no place on such a card: at the other side, else above or below it.
    const under = ([x, y]: readonly [number, number]) => m.chats.find((c) => (c.folded ? c.askF : c.askH) && x < X(c.x + half(m)) && x + w > X(c.x - half(m)) && y < Y(c.y + c.h! / 2) && y + h > Y(c.y - c.h! / 2));
    const [right, left] = [whole(sx + 14, sy - h / 2), whole(sx - 14 - w, sy - h / 2)];
    const first = sx + 14 + w > free - 8 ? left : right;
    const c = under(first);
    const spots = c ? [first, left, whole(sx + 14, Y(c.y - c.h! / 2) - 14 - h), whole(sx + 14, Y(c.y + c.h! / 2) + 14)] : [first];
    const [x, y] = spots.find((s) => !under(s)) ?? first;
    tipCard(x, y, w, h);
    let yy = y + 10;
    for (const [s, size, weight, high, colour] of rows) {
      g.font = font(size, weight);
      g.fillStyle = colour;
      g.fillText(s, Math.round(x + 14), Math.round((yy += high) - 5));
    }
  }
  function tipCard(x: number, y: number, w: number, h: number): void {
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
  }
  function tip(): void {
    const talk = m.hov ? letters.tips.get(m.hov) : undefined;
    if (talk && !dragged && !said.some(({ block: b }) => b.of === m.hov && b.newest && b.whole && reads(b))) {
      const { t, last, at } = talk;
      return tipOf(`${short(last.from)} to ${short(last.to)}`, last.text, `${plural(t.count, 'message')}, ${t.owed ? since(m, t, last) : `the last at ${when(m, last.at)}`}`, at);
    }
    const order = m.hov ? letters.orders.get(m.hov) : undefined;
    const orderSpot = orderAt.get(m.hov ?? '');
    const his = order && orderOf(m, order.c);
    if (his && orderSpot && !dragged) return tipOf(`You to ${short(order.c)}`, his.text, when(m, his.at), orderSpot);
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
    const [x, y] = [clamp(a.sg > 0 ? ox : ox - w, 8, Math.max(8, rightOf(m) - w - 12)), clamp(Y(a.gy) - 24, 8, Math.max(8, low(m) - h - 60))];
    tipCard(x, y, w, h);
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
  const letters = lettering(m);
  const said = shownNow(m, letters.blocks);
  const his = m.hisX === m.restX || rests(m) ? [] : m.roots.filter((c) => c.his && !m.loud.has(c.id)).map((c) => lineOf(c.id, leadCurves(m, c)));
  // Talks that have no line of their own: who of the two is led by the other one.
  const leds = new Map(letters.lines.flatMap(({ t, lead, hot }) => (lead && !t.now && !hot ? [[t.key, t.a === lead ? t.b : t.a] as const] : [])));
  const there = new Map<string, Box>();
  if (near > 0) for (const { block } of said) {
    const b = boxNow(block);
    if (b) there.set(block.id, b);
  }
  // What he can not read he can not press; the line itself he can.
  const reads = ({ id, after }: Shown['block']): boolean => near >= 0.5 && there.has(id) && (!after || there.has(after));
  const read = new Set(said.filter(({ block }) => reads(block)).map(({ block }) => block.of));
  const lost = new Set(letters.lines.filter(({ t }) => sees(t.a.inside, t.b.inside) < 0.5 || (leds.has(t.key) && isThere(leds.get(t.key)!, leadCurves(m, leds.get(t.key)!)) < 0.5)).map(({ t }) => t.key));
  const orderAt = new Map<string, readonly [number, number]>();
  for (const [id, { c, own }] of letters.orders) {
    const spot = c.inside >= 0.5 && isThere(c, leadCurves(m, c)) >= 0.5 ? seenOn(own, inWindow) : null;
    if (spot) orderAt.set(id, spot);
    else lost.add(id);
  }
  const layer = (hand: boolean): void => {
    onTop = hand;
    const of = <T,>(all: readonly T[], ids: (o: T) => (string | undefined)[]): readonly T[] => (m.hand.size ? all.filter((o) => ids(o).every((id) => id !== undefined && m.hand.has(id)) === hand) : all);
    const chats = of(m.chats, (c) => [c.id]);
    if (!hand) leads(); // a line never runs over a card, also not one between two that he holds
    if (!m.byName) for (const a of of(m.agents, (a) => [a.chat.id])) agentLine(a);
    if (!hand) for (const l of letters.lines) if (!m.heard || !isOnWay(m, l.t.key)) talkLine(l);
    if (!hand && m.heard) heardWays();
    if (!hand) for (const h of [...letters.rooms.filter(([id]) => read.has(id)), ...letters.hits, ...letters.levels.filter(([id]) => !read.has(id))]) (lost.has(h[0]) ? m.gone : m.hits).push(h);
    for (const w of of(said, ({ block }) => block.who.map((c) => c.id))) letter(w);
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
  };
  layer(false);
  if (m.hand.size) layer(true);
  onTop = false;
  tip();
  g.globalAlpha = 1;
}
